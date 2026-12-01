import { evaluateTokenTopUpRule } from "./tokenTopUpRule.js";

export function selectTokenThresholdSlots({
  candidates = [],
  maxTokenSlots = 1,
  nowMs = Date.now(),
  allowedChainIds = null,
  allowedTokensByChain = null,
} = {}) {
  const slotLimit = Math.max(0, Number(maxTokenSlots || 0));
  if (!Array.isArray(candidates) || slotLimit === 0) {
    return {
      maxTokenSlots: slotLimit,
      selected: [],
      queuedOrSkipped: [],
      totalQualifying: 0,
    };
  }

  const qualifying = [];
  const ineligible = [];

  for (const entry of candidates) {
    const rule = entry?.rule;
    const context = { ...(entry?.evalContext || {}), nowMs, allowedChainIds, allowedTokensByChain };
    const evaluation = evaluateTokenTopUpRule(rule, context);

    if (evaluation.allowed) {
      qualifying.push({
        rule,
        evaluation,
        priority: Number(entry?.priority ?? 0),
      });
    } else {
      ineligible.push({
        ruleId: rule?.id || null,
        tokenAddress: rule?.tokenAddress || null,
        chainId: rule?.chainId ?? null,
        reasons: evaluation.reasons || [],
      });
    }
  }

  qualifying.sort((a, b) => b.priority - a.priority);

  const selected = qualifying.slice(0, slotLimit).map((item, index) => ({
    slotIndex: index + 1,
    ruleId: item.rule.id,
    walletId: item.rule.walletId,
    chainId: item.rule.chainId,
    tokenAddress: item.rule.tokenAddress,
    topUpAmountRaw: item.evaluation.topUpAmountRaw,
    loopEnabled: Boolean(item.evaluation.loopEnabled),
    priority: item.priority,
  }));

  const overflow = qualifying.slice(slotLimit).map((item) => ({
    ruleId: item.rule.id,
    tokenAddress: item.rule.tokenAddress,
    chainId: item.rule.chainId,
    reasons: ["TOKEN_SLOT_CAPACITY_FULL"],
  }));

  return {
    maxTokenSlots: slotLimit,
    selected,
    queuedOrSkipped: [...overflow, ...ineligible],
    totalQualifying: qualifying.length,
  };
}
