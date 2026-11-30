export function normalizeAddress(addr) {
  if (!addr || typeof addr !== "string") return null;
  const clean = addr.trim().toLowerCase();
  const hex = clean.startsWith("0x") ? clean.slice(2) : clean;
  if (!/^[0-9a-f]{40}$/.test(hex)) return null;
  return `0x${hex}`;
}

export function parseBigIntOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  try {
    return BigInt(val);
  } catch {
    return null;
  }
}

export function computeMinOutWei(expectedOutWei, maxSlippageBps = 100) {
  const expected = parseBigIntOrNull(expectedOutWei);
  if (expected === null || expected < 0n) return null;
  const bps = Number(maxSlippageBps);
  if (!Number.isFinite(bps) || bps < 0 || bps > 10000) {
    throw new Error("Invalid maxSlippageBps");
  }
  const keep = BigInt(10000 - Math.floor(bps));
  return ((expected * keep) / 10000n).toString();
}

export function evaluateExecutionPolicy({
  rule,
  session,
  steps = [],
  market = {},
  expectedOutWei = null,
  amountOutMinimumWei = null,
  nowMs = Date.now(),
}) {
  if (!session || !session.account) {
    return { allowed: false, code: "NO_SESSION_ACCOUNT", reason: "Missing session account" };
  }
  if (session.revoked || session.status === "revoked") {
    return { allowed: false, code: "SESSION_REVOKED", reason: "Session permission revoked" };
  }
  if (session.expiresAt) {
    const exp = Date.parse(session.expiresAt);
    if (!Number.isNaN(exp) && nowMs >= exp) {
      return { allowed: false, code: "SESSION_EXPIRED", reason: "Session permission expired" };
    }
  }

  const maxGasGwei = Number(
    rule?.sessionPolicy?.maxGasGwei ?? session?.maxGasGwei ?? Number.POSITIVE_INFINITY
  );
  const currentGasGwei = Number(market?.gasGwei ?? 0);
  if (Number.isFinite(maxGasGwei) && Number.isFinite(currentGasGwei) && currentGasGwei > maxGasGwei) {
    return {
      allowed: false,
      code: "GAS_CEILING_EXCEEDED",
      reason: `Gas ${currentGasGwei} gwei exceeds ceiling ${maxGasGwei} gwei`,
    };
  }

  const rawTargets =
    Array.isArray(session?.allowedTargets) && session.allowedTargets.length > 0
      ? session.allowedTargets
      : rule?.sessionPolicy?.allowedTargets ?? [];
  const allowlist = new Set(rawTargets.map(normalizeAddress).filter(Boolean));

  const sessionCap = parseBigIntOrNull(session?.spendLimitWei);
  const policyCap = parseBigIntOrNull(rule?.sessionPolicy?.maxSpendWei);
  const effectiveCap =
    sessionCap !== null && policyCap !== null
      ? sessionCap < policyCap
        ? sessionCap
        : policyCap
      : sessionCap ?? policyCap;

  let totalValueWei = 0n;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const normalizedTo = normalizeAddress(step?.to);
    if (allowlist.size > 0 && (!normalizedTo || !allowlist.has(normalizedTo))) {
      return {
        allowed: false,
        code: "TARGET_NOT_ALLOWED",
        reason: `Step ${i + 1} target ${step?.to || "unknown"} not in allowlist`,
      };
    }
    const val = parseBigIntOrNull(step?.valueWei ?? "0") ?? 0n;
    if (val < 0n) {
      return { allowed: false, code: "NEGATIVE_VALUE", reason: "Step valueWei cannot be negative" };
    }
    totalValueWei += val;
  }

  if (effectiveCap !== null && totalValueWei > effectiveCap) {
    return {
      allowed: false,
      code: "SPEND_CAP_EXCEEDED",
      reason: `Total spend ${totalValueWei.toString()} wei exceeds cap ${effectiveCap.toString()} wei`,
    };
  }

  const maxSlippageBps = Number(rule?.settlement?.maxSlippageBps ?? 100);
  const expOut = parseBigIntOrNull(expectedOutWei);
  const minOut = parseBigIntOrNull(amountOutMinimumWei);
  if (expOut !== null && minOut !== null && expOut > 0n && minOut < expOut) {
    const impliedBps = Number(((expOut - minOut) * 10000n) / expOut);
    if (impliedBps > maxSlippageBps) {
      return {
        allowed: false,
        code: "SLIPPAGE_EXCEEDED",
        reason: `Implied slippage ${impliedBps} bps exceeds ${maxSlippageBps} bps`,
      };
    }
  }

  return {
    allowed: true,
    code: "POLICY_OK",
    reason: "All session, target, spend, gas, and slippage checks passed",
    totalValueWei: totalValueWei.toString(),
  };
}
