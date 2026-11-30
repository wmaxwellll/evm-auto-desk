const BPS_DENOMINATOR = 10_000n;

function normalizeChainList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function normalizeTargetSet(value) {
  if (!Array.isArray(value)) return new Set();
  return new Set(
    value
      .filter((addr) => typeof addr === "string" && addr.trim().length > 0)
      .map((addr) => {
        const clean = addr.trim().toLowerCase();
        return clean.startsWith("0x") ? clean : `0x${clean}`;
      })
  );
}

function toBigIntSafe(val, fallback = 0n) {
  if (val === null || val === undefined || val === "") return fallback;
  return BigInt(String(val));
}

export function computeAmountOutMinimumWei(expectedOutWei, maxSlippageBps) {
  if (expectedOutWei === null || expectedOutWei === undefined || expectedOutWei === "") {
    return null;
  }
  const expected = BigInt(String(expectedOutWei));
  if (expected < 0n) {
    throw new Error("expectedOutWei must be non-negative");
  }
  const bps = BigInt(Math.max(0, Math.floor(Number(maxSlippageBps ?? 0))));
  if (bps >= BPS_DENOMINATOR) {
    throw new Error("maxSlippageBps must be less than 10000");
  }
  return ((expected * (BPS_DENOMINATOR - bps)) / BPS_DENOMINATOR).toString();
}

export function evaluateExecutionPolicy({
  rule = {},
  session = null,
  call = {},
  market = {},
  nowMs = Date.now(),
  cumulativeSpendWei = 0n,
  expectedOutWei = null,
  amountOutMinimumWei = null,
  maxSlippageBps = null,
} = {}) {
  const account = session?.account ?? null;
  if (!account) {
    return { allowed: false, stage: "session", reason: "missing_session_account" };
  }

  if (session?.revoked || session?.status === "revoked") {
    return { allowed: false, stage: "session", reason: "session_revoked" };
  }

  const expiresAtMs = session?.expiresAt ? Date.parse(session.expiresAt) : NaN;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return { allowed: false, stage: "session", reason: "session_expired" };
  }

  // Multi-chain allowlist enforcement
  const stepChainId = Number(call?.chainId ?? rule?.chainId ?? 0);
  const allowedChainIds = normalizeChainList(
    session?.allowedChainIds ?? rule?.allowedChainIds ?? rule?.sessionPolicy?.allowedChainIds
  );

  if (stepChainId > 0) {
    if (allowedChainIds.length > 0) {
      if (!allowedChainIds.includes(stepChainId)) {
        return {
          allowed: false,
          stage: "chain",
          reason: `chain_${stepChainId}_not_in_session_allowlist`,
        };
      }
    } else if (session?.chainId && Number(session.chainId) !== stepChainId) {
      return {
        allowed: false,
        stage: "chain",
        reason: `chain_${stepChainId}_mismatches_session_${session.chainId}`,
      };
    }
  }

  // Target allowlist enforcement
  const targetAddr =
    typeof call?.to === "string" && call.to.trim()
      ? call.to.trim().toLowerCase()
      : "";
  const allowedTargets = normalizeTargetSet(
    session?.allowedTargets ?? rule?.sessionPolicy?.allowedTargets ?? rule?.allowedTargets
  );
  if (!targetAddr || allowedTargets.size === 0 || !allowedTargets.has(targetAddr)) {
    return {
      allowed: false,
      stage: "target",
      reason: `target_${targetAddr || "missing"}_not_in_allowlist`,
    };
  }

  // Gas ceiling enforcement
  const gasGwei = Number(market?.gasGwei ?? 0);
  const maxGasGwei = Number(
    rule?.sessionPolicy?.maxGasGwei ?? rule?.maxGasGwei ?? session?.maxGasGwei ?? Infinity
  );
  if (Number.isFinite(maxGasGwei) && gasGwei > maxGasGwei) {
    return {
      allowed: false,
      stage: "gas",
      reason: `gas_${gasGwei}_exceeds_max_${maxGasGwei}`,
    };
  }

  // Spend cap enforcement
  const callValueWei = toBigIntSafe(call?.valueWei ?? call?.amountWei ?? "0", 0n);
  const nextCumulativeWei = toBigIntSafe(cumulativeSpendWei, 0n) + callValueWei;
  const maxSpendWeiRaw =
    session?.spendLimitWei ??
    rule?.sessionPolicy?.maxSpendWei ??
    rule?.caps?.maxAllocationWei ??
    null;

  if (maxSpendWeiRaw !== null && maxSpendWeiRaw !== undefined && String(maxSpendWeiRaw) !== "") {
    const capWei = BigInt(String(maxSpendWeiRaw));
    if (nextCumulativeWei > capWei) {
      return {
        allowed: false,
        stage: "spend",
        reason: `spend_${nextCumulativeWei.toString()}_exceeds_cap_${capWei.toString()}`,
      };
    }
  }

  // Per-step slippage & minimum output enforcement
  const effectiveExpectedOut =
    call?.expectedOutWei ?? expectedOutWei ?? null;
  const effectiveBps = Number(
    call?.maxSlippageBps ??
      maxSlippageBps ??
      rule?.settlement?.maxSlippageBps ??
      rule?.maxSlippageBps ??
      100
  );

  let effectiveMinOut = call?.amountOutMinimumWei ?? amountOutMinimumWei ?? null;
  if (
    (effectiveMinOut === null || effectiveMinOut === undefined || effectiveMinOut === "") &&
    effectiveExpectedOut !== null &&
    effectiveExpectedOut !== undefined &&
    effectiveExpectedOut !== ""
  ) {
    effectiveMinOut = computeAmountOutMinimumWei(effectiveExpectedOut, effectiveBps);
  }

  if (
    effectiveExpectedOut !== null &&
    effectiveExpectedOut !== undefined &&
    effectiveExpectedOut !== ""
  ) {
    const expectedBig = BigInt(String(effectiveExpectedOut));
    if (expectedBig < 0n) {
      return {
        allowed: false,
        stage: "slippage",
        reason: "negative_expected_output",
      };
    }
    if (effectiveMinOut !== null && effectiveMinOut !== undefined && effectiveMinOut !== "") {
      const minOutBig = BigInt(String(effectiveMinOut));
      if (minOutBig < 0n || minOutBig > expectedBig) {
        return {
          allowed: false,
          stage: "slippage",
          reason: `invalid_min_out_${minOutBig.toString()}_for_expected_${expectedBig.toString()}`,
        };
      }
      const derivedFloor = computeAmountOutMinimumWei(expectedBig, effectiveBps);
      if (minOutBig < BigInt(derivedFloor)) {
        return {
          allowed: false,
          stage: "slippage",
          reason: `min_out_${minOutBig.toString()}_below_slippage_floor_${derivedFloor}`,
        };
      }
    }
  }

  return {
    allowed: true,
    stage: "ok",
    reason: "policy_passed",
    nextCumulativeSpendWei: nextCumulativeWei.toString(),
    amountOutMinimumWei: effectiveMinOut != null ? String(effectiveMinOut) : null,
  };
}
