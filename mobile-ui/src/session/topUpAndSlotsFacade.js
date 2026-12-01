import { createTokenTopUpRule, evaluateTokenTopUpRule } from "./tokenTopUpRule.js";
import { selectTokenThresholdSlots } from "./tokenThresholdSlots.js";

export function createTopUpAndSlotsController({ maxTokenSlots = 3 } = {}) {
  const rules = new Map();
  let slotLimit = Math.max(0, Number(maxTokenSlots ?? 3));

  function cloneRule(rule) {
    return { ...rule, loop: { ...rule.loop } };
  }

  function upsertRule(params) {
    const rule = createTokenTopUpRule(params);
    rules.set(rule.id, rule);
    return cloneRule(rule);
  }

  function setRuleEnabled(ruleId, enabled) {
    const id = String(ruleId || "").trim();
    const existing = rules.get(id);
    if (!existing) {
      return { ok: false, error: "RULE_NOT_FOUND" };
    }
    const updated = {
      ...existing,
      enabled: Boolean(enabled),
      loop: { ...existing.loop },
    };
    rules.set(id, updated);
    return { ok: true, rule: cloneRule(updated) };
  }

  function setRuleLoopEnabled(ruleId, loopEnabled) {
    const id = String(ruleId || "").trim();
    const existing = rules.get(id);
    if (!existing) {
      return { ok: false, error: "RULE_NOT_FOUND" };
    }
    const updated = {
      ...existing,
      loop: {
        ...existing.loop,
        enabled: Boolean(loopEnabled),
      },
    };
    rules.set(id, updated);
    return { ok: true, rule: cloneRule(updated) };
  }

  function setRuleHoldAndCooldown(ruleId, { maxHoldMs, cooldownMs } = {}) {
    const id = String(ruleId || "").trim();
    const existing = rules.get(id);
    if (!existing) {
      return { ok: false, error: "RULE_NOT_FOUND" };
    }
    const nextMaxHold =
      maxHoldMs !== undefined && maxHoldMs !== null
        ? Math.max(0, Number(maxHoldMs) || 0)
        : existing.maxHoldMs;
    const nextCooldown =
      cooldownMs !== undefined && cooldownMs !== null
        ? Math.max(0, Number(cooldownMs) || 0)
        : existing.cooldownMs;

    const updated = {
      ...existing,
      maxHoldMs: nextMaxHold,
      cooldownMs: nextCooldown,
      loop: { ...existing.loop },
    };
    rules.set(id, updated);
    return { ok: true, rule: cloneRule(updated) };
  }

  function setMaxTokenSlots(nextMaxSlots) {
    slotLimit = Math.max(0, Number(nextMaxSlots ?? 0));
    return { ok: true, maxTokenSlots: slotLimit };
  }

  function listRules({ walletId = null, chainId = null } = {}) {
    return Array.from(rules.values())
      .filter((r) => (walletId ? r.walletId === String(walletId) : true))
      .filter((r) => (chainId !== null && chainId !== undefined ? Number(r.chainId) === Number(chainId) : true))
      .map(cloneRule);
  }

  function evaluateSingle(ruleId, context = {}) {
    const rule = rules.get(String(ruleId || "").trim());
    if (!rule) {
      return { allowed: false, reasons: ["RULE_NOT_FOUND"] };
    }
    return evaluateTokenTopUpRule(rule, context);
  }

  function planTickSlots({
    contextsByRuleId = {},
    prioritiesByRuleId = {},
    nowMs = Date.now(),
    allowedChainIds = null,
    allowedTokensByChain = null,
  } = {}) {
    const candidates = Array.from(rules.values()).map((rule) => ({
      rule,
      evalContext: contextsByRuleId[rule.id] || {},
      priority: prioritiesByRuleId[rule.id] ?? 0,
    }));

    return selectTokenThresholdSlots({
      candidates,
      maxTokenSlots: slotLimit,
      nowMs,
      allowedChainIds,
      allowedTokensByChain,
    });
  }

  return {
    upsertRule,
    setRuleEnabled,
    setRuleLoopEnabled,
    setRuleHoldAndCooldown,
    setMaxTokenSlots,
    listRules,
    evaluateSingle,
    planTickSlots,
    getMaxTokenSlots: () => slotLimit,
  };
}
