import { validateSessionPermission } from "./sessionKeyClient.js";

function normalizeHexAddr(addr) {
  if (!addr || typeof addr !== "string") return null;
  const trimmed = addr.trim().toLowerCase();
  const hex = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-f]{40}$/.test(hex)) return null;
  return `0x${hex}`;
}

function parseBigIntSafe(val, fallback = null) {
  if (val === null || val === undefined || val === "") return fallback;
  try {
    return BigInt(val);
  } catch {
    return fallback;
  }
}

export function computeAmountOutMinimumWei(expectedOutWei, maxSlippageBps = 100) {
  const expectedOut = parseBigIntSafe(expectedOutWei, null);
  if (expectedOut === null || expectedOut < 0n) {
    return null;
  }

  const bpsNum = Number(maxSlippageBps);
  if (!Number.isFinite(bpsNum) || bpsNum < 0) {
    throw new Error("maxSlippageBps must be a non-negative number");
  }
  if (bpsNum > 10000) {
    throw new Error("maxSlippageBps cannot exceed 10000 bps (100%)");
  }

  const keepBps = BigInt(10000 - Math.floor(bpsNum));
  return ((expectedOut * keepBps) / 10000n).toString();
}

export function computeImpliedSlippageBps(expectedOutWei, amountOutMinimumWei) {
  const expectedOut = parseBigIntSafe(expectedOutWei, null);
  const minOut = parseBigIntSafe(amountOutMinimumWei, null);
  if (expectedOut === null || minOut === null || expectedOut <= 0n) {
    return null;
  }
  if (minOut >= expectedOut) return 0;
  const diff = expectedOut - minOut;
  return Number((diff * 10000n) / expectedOut);
}

export function evaluateSendCallsPreflight({
  rule,
  session,
  calls = [],
  slippageBps = null,
  expectedOutWei = null,
  amountOutMinimumWei = null,
  nowMs = Date.now(),
}) {
  const sessionCheck = validateSessionPermission(session, nowMs);
  if (!sessionCheck.valid) {
    return {
      allowed: false,
      stage: "session",
      reason: sessionCheck.reason,
    };
  }

  const normalizedCalls = Array.isArray(calls) ? calls : [];
  if (normalizedCalls.length === 0) {
    return {
      allowed: false,
      stage: "calls",
      reason: "No encoded calls provided for preflight check",
    };
  }

  // 1. Enforce allowedTargets allowlist
  const rawTargets =
    Array.isArray(session?.allowedTargets) && session.allowedTargets.length > 0
      ? session.allowedTargets
      : Array.isArray(rule?.sessionPolicy?.allowedTargets)
        ? rule.sessionPolicy.allowedTargets
        : [];

  const allowlist = new Set(
    rawTargets.map(normalizeHexAddr).filter(Boolean)
  );

  if (allowlist.size > 0) {
    for (let i = 0; i < normalizedCalls.length; i++) {
      const target = normalizeHexAddr(normalizedCalls[i]?.to);
      if (!target || !allowlist.has(target)) {
        return {
          allowed: false,
          stage: "allowedTargets",
          reason: `Call #${i + 1} target ${normalizedCalls[i]?.to || "unknown"} is not in allowedTargets`,
        };
      }
    }
  }

  // 2. Enforce maxSpendWei / spendLimitWei across all calls in the batch
  const sessionCap = parseBigIntSafe(session?.spendLimitWei, null);
  const policyCap = parseBigIntSafe(rule?.sessionPolicy?.maxSpendWei, null);
  const effectiveCap =
    sessionCap !== null && policyCap !== null
      ? sessionCap < policyCap
        ? sessionCap
        : policyCap
      : sessionCap ?? policyCap;

  let totalValueWei = 0n;
  for (const call of normalizedCalls) {
    const v = parseBigIntSafe(call?.valueWei, 0n);
    if (v < 0n) {
      return {
        allowed: false,
        stage: "maxSpendWei",
        reason: "Call valueWei cannot be negative",
      };
    }
    totalValueWei += v;
  }

  if (effectiveCap !== null && totalValueWei > effectiveCap) {
    return {
      allowed: false,
      stage: "maxSpendWei",
      reason: `Batch spend ${totalValueWei.toString()} wei exceeds max cap ${effectiveCap.toString()} wei`,
    };
  }

  // 3. Enforce maxSlippageBps tolerance
  const maxSlippageBps = Number(
    rule?.settlement?.maxSlippageBps ?? session?.maxSlippageBps ?? 100
  );
  const explicitSlippageBps =
    slippageBps !== null && slippageBps !== undefined ? Number(slippageBps) : null;
  const impliedSlippageBps = computeImpliedSlippageBps(
    expectedOutWei,
    amountOutMinimumWei
  );
  const effectiveSlippageBps =
    explicitSlippageBps !== null && Number.isFinite(explicitSlippageBps)
      ? explicitSlippageBps
      : impliedSlippageBps;

  if (
    effectiveSlippageBps !== null &&
    Number.isFinite(maxSlippageBps) &&
    effectiveSlippageBps > maxSlippageBps
  ) {
    return {
      allowed: false,
      stage: "slippage",
      reason: `Slippage ${effectiveSlippageBps} bps exceeds maxSlippageBps (${maxSlippageBps} bps)`,
    };
  }

  return {
    allowed: true,
    stage: "preflight",
    reason: "Preflight passed: session active, targets allowlisted, spend and slippage within bounds",
    totalValueWei: totalValueWei.toString(),
    effectiveSlippageBps,
    maxSlippageBps,
  };
}
