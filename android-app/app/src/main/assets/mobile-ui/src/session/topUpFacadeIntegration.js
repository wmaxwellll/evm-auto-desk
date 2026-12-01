import { createTopUpAndSlotsController } from "./topUpAndSlotsFacade.js";

export function createTopUpFacadeBinding({ maxTokenSlots = 3 } = {}) {
  const controller = createTopUpAndSlotsController({ maxTokenSlots });
  let lastPlan = {
    maxTokenSlots: controller.getMaxTokenSlots(),
    selected: [],
    queuedOrSkipped: [],
    totalQualifying: 0,
  };

  function upsertRule(ruleInput) {
    return controller.upsertRule(ruleInput);
  }

  function setRuleEnabled(ruleId, enabled) {
    return controller.setRuleEnabled(ruleId, enabled);
  }

  function setRuleLoopEnabled(ruleId, loopEnabled) {
    return controller.setRuleLoopEnabled(ruleId, loopEnabled);
  }

  function setManualTiming(ruleId, timingPatch) {
    return controller.setManualTimingOption(ruleId, timingPatch);
  }

  function setMaxTokenSlots(nextSlots) {
    const res = controller.setMaxTokenSlots(nextSlots);
    lastPlan = { ...lastPlan, maxTokenSlots: res.maxTokenSlots };
    return res;
  }

  function runTickPlan(planInput = {}) {
    lastPlan = controller.planTickSlots(planInput);
    return lastPlan;
  }

  function getUiSlice({ walletId = null, chainId = null } = {}) {
    return {
      maxTokenSlots: controller.getMaxTokenSlots(),
      rules: controller.listRules({ walletId, chainId }),
      lastPlan,
    };
  }

  return {
    controller,
    upsertRule,
    setRuleEnabled,
    setRuleLoopEnabled,
    setManualTiming,
    setMaxTokenSlots,
    runTickPlan,
    getUiSlice,
  };
}
