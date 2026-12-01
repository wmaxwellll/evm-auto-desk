export function createTokenTopUpRule({
  id,
  walletId,
  chainId,
  tokenAddress = "NATIVE",
  decimals = 18,
  minBalanceRaw = "0",
  topUpAmountRaw = "0",
  maxTopUpAmountRaw = "0",
  maxWindowSpendRaw = "0",
  maxHoldMs = 0,
  cooldownMs = 0,
  enabled = true,
  loopEnabled = false,
  maxLoops = 0,
  maxTotalLoopSpendRaw = "0",
} = {}) {
  const cleanId = String(id || "").trim();
  const cleanWalletId = String(walletId || "").trim();
  const numericChainId = Number(chainId);
  const cleanToken = String(tokenAddress || "NATIVE").trim();
  const numericDecimals = Number(decimals);
  const cleanMaxLoops = Math.max(0, Number(maxLoops || 0));

  if (!cleanId) {
    throw new Error("Top-up rule requires an id");
  }
  if (!cleanWalletId) {
    throw new Error("Top-up rule requires a walletId");
  }
  if (!Number.isInteger(numericChainId) || numericChainId <= 0) {
    throw new Error("Top-up rule requires a valid positive chainId");
  }
  if (!cleanToken) {
    throw new Error("Top-up rule requires a tokenAddress or NATIVE");
  }

  return {
    id: cleanId,
    kind: "TOKEN_TOP_UP",
    walletId: cleanWalletId,
    chainId: numericChainId,
    tokenAddress: cleanToken,
    decimals: Number.isInteger(numericDecimals) && numericDecimals >= 0 ? numericDecimals : 18,
    minBalanceRaw: BigInt(minBalanceRaw).toString(),
    topUpAmountRaw: BigInt(topUpAmountRaw).toString(),
    maxTopUpAmountRaw: BigInt(maxTopUpAmountRaw).toString(),
    maxWindowSpendRaw: BigInt(maxWindowSpendRaw).toString(),
    maxHoldMs: Math.max(0, Number(maxHoldMs || 0)),
    cooldownMs: Math.max(0, Number(cooldownMs || 0)),
    enabled: Boolean(enabled),
    loop: {
      enabled: Boolean(loopEnabled),
      maxLoops: cleanMaxLoops,
      maxTotalLoopSpendRaw: BigInt(maxTotalLoopSpendRaw).toString(),
    },
  };
}

export function evaluateTokenTopUpRule(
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
  if (!rule || rule.kind !== "TOKEN_TOP_UP") {
    return { allowed: false, reasons: ["INVALID_TOP_UP_RULE"] };
  }

  const reasons = [];
  const currentBal = BigInt(currentBalanceRaw);
  const minBal = BigInt(rule.minBalanceRaw || "0");
  const topUpAmt = BigInt(rule.topUpAmountRaw || "0");
  const maxTopUp = BigInt(rule.maxTopUpAmountRaw || "0");
  const spentWindow = BigInt(spentInWindowRaw || "0");
  const maxWindow = BigInt(rule.maxWindowSpendRaw || "0");
  const loopConfig = rule.loop || { enabled: false, maxLoops: 0, maxTotalLoopSpendRaw: "0" };
  const loopCount = Math.max(0, Number(completedLoops || 0));
  const totalLoopSpent = BigInt(totalLoopSpendRaw || "0");
  const maxTotalLoopSpend = BigInt(loopConfig.maxTotalLoopSpendRaw || "0");
  const maxHold = Math.max(0, Number(rule.maxHoldMs || 0));
  const cooldown = Math.max(0, Number(rule.cooldownMs || 0));
  const now = Number(nowMs);

  if (!rule.enabled) {
    reasons.push("RULE_DISABLED");
  }
  if (topUpAmt <= 0n) {
    reasons.push("INVALID_TOP_UP_AMOUNT");
  }
  if (loopConfig.enabled) {
    if (loopConfig.maxLoops > 0 && loopCount >= loopConfig.maxLoops) {
      reasons.push("MAX_TRADING_LOOPS_REACHED");
    }
    if (maxTotalLoopSpend > 0n && totalLoopSpent + topUpAmt > maxTotalLoopSpend) {
      reasons.push("EXCEEDS_TOTAL_LOOP_SPEND_CAP");
    }
  } else if (loopCount > 0) {
    reasons.push("TRADING_LOOP_NOT_ENABLED");
  }
  if (heldSinceMs !== null && heldSinceMs !== undefined && maxHold > 0 && now - Number(heldSinceMs) > maxHold) {
    reasons.push("MAX_HOLD_EXCEEDED");
  }
  if (Array.isArray(allowedChainIds) && !allowedChainIds.map(Number).includes(Number(rule.chainId))) {
    reasons.push("CHAIN_OUT_OF_SCOPE");
  }
  if (allowedTokensByChain && typeof allowedTokensByChain === "object") {
    const chainAllowlist = allowedTokensByChain[String(rule.chainId)] ?? allowedTokensByChain[rule.chainId];
    if (Array.isArray(chainAllowlist)) {
      const normalizedAllowed = chainAllowlist.map((t) => String(t).toLowerCase());
      if (!normalizedAllowed.includes(String(rule.tokenAddress).toLowerCase())) {
        reasons.push("TOKEN_OUT_OF_SCOPE");
      }
    }
  }
  if (currentBal >= minBal) {
    reasons.push("BALANCE_ABOVE_THRESHOLD");
  }
  if (maxTopUp > 0n && topUpAmt > maxTopUp) {
    reasons.push("EXCEEDS_MAX_TOP_UP_CAP");
  }
  if (maxWindow > 0n && spentWindow + topUpAmt > maxWindow) {
    reasons.push("EXCEEDS_WINDOW_SPEND_CAP");
  }
  if (lastTopUpAtMs !== null && lastTopUpAtMs !== undefined && cooldown > 0 && now - Number(lastTopUpAtMs) < cooldown) {
    reasons.push("TOP_UP_COOLDOWN_ACTIVE");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    ruleId: rule.id,
    walletId: rule.walletId,
    chainId: rule.chainId,
    tokenAddress: rule.tokenAddress,
    topUpAmountRaw: topUpAmt.toString(),
    maxHoldMs: maxHold,
    cooldownMs: cooldown,
    loopEnabled: Boolean(loopConfig.enabled),
  };
}
