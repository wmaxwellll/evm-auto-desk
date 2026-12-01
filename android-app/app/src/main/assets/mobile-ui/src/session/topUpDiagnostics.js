import { evaluateTokenTopUpRule } from "./tokenTopUpRule.js";

export function buildRuleDiagnostic(
  rule,
  {
    currentBalanceRaw = "0",
    spentInWindowRaw = "0",
    completedLoops = 0,
    totalLoopSpendRaw = "0",
    heldSinceMs = null,
    lastTopUpAtMs = null,
    nowMs = Date.now(),
    allowedChainIds = null,
    allowedTokensByChain = null,
  } = {},
) {
  const evaluation = evaluateTokenTopUpRule(rule, {
    currentBalanceRaw,
    spentInWindowRaw,
    completedLoops,
    totalLoopSpendRaw,
    heldSinceMs,
    lastTopUpAtMs,
    nowMs,
    allowedChainIds,
    allowedTokensByChain,
  });

  const now = Number(nowMs);
  const cooldownMs = Number(evaluation.cooldownMs || 0);
  const maxHoldMs = Number(evaluation.maxHoldMs || 0);

  const cooldownRemainingMs =
    lastTopUpAtMs !== null && lastTopUpAtMs !== undefined && cooldownMs > 0
      ? Math.max(0, cooldownMs - (now - Number(lastTopUpAtMs)))
      : 0;

  const holdElapsedMs =
    heldSinceMs !== null && heldSinceMs !== undefined
      ? Math.max(0, now - Number(heldSinceMs))
      : 0;

  const holdRemainingMs =
    heldSinceMs !== null && heldSinceMs !== undefined && maxHoldMs > 0
      ? Math.max(0, maxHoldMs - holdElapsedMs)
      : null;

  const maxWindow = BigInt(rule?.maxWindowSpendRaw || "0");
  const spentWindow = BigInt(spentInWindowRaw || "0");
  const windowRemainingRaw =
    maxWindow > 0n
      ? (maxWindow > spentWindow ? maxWindow - spentWindow : 0n).toString()
      : null;

  const maxTotalLoop = BigInt(rule?.loop?.maxTotalLoopSpendRaw || "0");
  const loopSpent = BigInt(totalLoopSpendRaw || "0");
  const loopSpendRemainingRaw =
    maxTotalLoop > 0n
      ? (maxTotalLoop > loopSpent ? maxTotalLoop - loopSpent : 0n).toString()
      : null;

  return {
    ruleId: rule?.id || null,
    walletId: rule?.walletId || null,
    chainId: rule?.chainId ?? null,
    tokenAddress: rule?.tokenAddress || null,
    enabled: Boolean(rule?.enabled),
    loopEnabled: Boolean(rule?.loop?.enabled),
    allowed: Boolean(evaluation.allowed),
    reasons: evaluation.reasons || [],
    cooldownRemainingMs,
    holdElapsedMs,
    holdRemainingMs,
    windowRemainingRaw,
    loopSpendRemainingRaw,
  };
}
