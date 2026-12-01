import { createTokenTopUpRule, evaluateTokenTopUpRule } from "./tokenTopUpRule.js";
import { selectTokenThresholdSlots } from "./tokenThresholdSlots.js";

export function createTopUpAndSlotsController({ maxTokenSlots = 3 } = {}) {
  const rules = new Map();
  let slotLimit = Math.max(0, Number(maxTokenSlots ?? 3));

  function cloneRule(rule) {
    return {
      ...rule,
      manualTiming: { ...(rule.manualTiming || { maxHoldManual: false, cooldownManual: false }) },
      loop: { ...rule.loop },
    };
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
      manualTiming: { ...existing.manualTiming },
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
      manualTiming: { ...existing.manualTiming },
      loop: {
        ...existing.loop,
        enabled: Boolean(loopEnabled),
      },
    };
    rules.set(id, updated);
    return { ok: true, rule: cloneRule(updated) };
  }

  function setManualTimingOption(
    ruleId,
    { maxHoldManual, cooldownManual, maxHoldMs, cooldownMs } = {},
  ) {
    const id = String(ruleId || "").trim();
    const existing = rules.get(id);
    if (!existing) {
      return { ok: false, error: "RULE_NOT_FOUND" };
    }

    const currentManual = existing.manualTiming || {
      maxHoldManual: false,
      cooldownManual: false,
    };

    const nextHoldManual =
      maxHoldManual !== undefined && maxHoldManual !== null
        ? Boolean(maxHoldManual)
        : currentManual.maxHoldManual;

    const nextCooldownManual =
      cooldownManual !== undefined && cooldownManual !== null
        ? Boolean(cooldownManual)
        : currentManual.cooldownManual;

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
      manualTiming: {
        maxHoldManual: nextHoldManual,
        cooldownManual: nextCooldownManual,
      },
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
      .filter((r) =>
        chainId !== null && chainId !== undefined ? Number(r.chainId) === Number(chainId) : true,
      )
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
    setManualTimingOption,
    setMaxTokenSlots,
    listRules,
    evaluateSingle,
    planTickSlots,
    getMaxTokenSlots: () => slotLimit,
  };
}
