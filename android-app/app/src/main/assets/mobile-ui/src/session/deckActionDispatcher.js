export function createDeckActionDispatcher({ deckState, binding = null } = {}) {
  if (!deckState || typeof deckState.getState !== "function") {
    throw new Error("deckState with getState() is required");
  }

  function currentSnapshot() {
    if (binding && typeof binding.getSnapshot === "function") {
      return binding.getSnapshot();
    }
    return deckState.getState();
  }

  function dispatch(command = {}) {
    const type = String(command?.type || "").trim().toUpperCase();
    const payload = command?.payload && typeof command.payload === "object" ? command.payload : {};
    const nowMs = command?.nowMs ?? payload?.nowMs ?? Date.now();

    if (!type) {
      return { ok: false, error: "MISSING_ACTION_TYPE", snapshot: currentSnapshot() };
    }

    switch (type) {
      case "SET_GLOBAL_PAUSED": {
        deckState.setGlobalPaused(Boolean(payload.paused), nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "SET_MAX_TOKEN_SLOTS": {
        if (payload.maxTokenSlots === undefined && payload.slots === undefined) {
          return { ok: false, error: "MISSING_SLOTS", snapshot: currentSnapshot() };
        }
        const slots = payload.maxTokenSlots !== undefined ? payload.maxTokenSlots : payload.slots;
        deckState.setMaxTokenSlots(slots, nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "SET_RULE_ENABLED": {
        if (!payload.ruleId) {
          return { ok: false, error: "MISSING_RULE_ID", snapshot: currentSnapshot() };
        }
        deckState.setRuleEnabled(payload.ruleId, Boolean(payload.enabled), nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "SET_RULE_LOOP": {
        if (!payload.ruleId) {
          return { ok: false, error: "MISSING_RULE_ID", snapshot: currentSnapshot() };
        }
        deckState.setRuleLoop(
          payload.ruleId,
          { enabled: payload.enabled, maxLoops: payload.maxLoops },
          nowMs,
        );
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "SET_RULE_MANUAL_TIMING": {
        if (!payload.ruleId) {
          return { ok: false, error: "MISSING_RULE_ID", snapshot: currentSnapshot() };
        }
        deckState.setRuleManualTiming(
          payload.ruleId,
          {
            maxHoldManual: payload.maxHoldManual,
            maxHoldMs: payload.maxHoldMs,
            cooldownManual: payload.cooldownManual,
            cooldownMs: payload.cooldownMs,
          },
          nowMs,
        );
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "ENQUEUE_FALLBACK": {
        if (!payload.item || !payload.item.id) {
          return { ok: false, error: "INVALID_FALLBACK_ITEM", snapshot: currentSnapshot() };
        }
        deckState.enqueueFallbackItem(payload.item, nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "APPROVE_FALLBACK": {
        if (!payload.itemId) {
          return { ok: false, error: "MISSING_ITEM_ID", snapshot: currentSnapshot() };
        }
        deckState.approveFallbackItem(payload.itemId, payload.note || "", nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "REJECT_FALLBACK": {
        if (!payload.itemId) {
          return { ok: false, error: "MISSING_ITEM_ID", snapshot: currentSnapshot() };
        }
        deckState.rejectFallbackItem(payload.itemId, payload.reason || "USER_REJECTED", nowMs);
        return { ok: true, action: type, snapshot: currentSnapshot() };
      }
      case "SWITCH_CHANNEL": {
        const screen = payload.screen || payload.channel;
        if (!screen) {
          return { ok: false, error: "MISSING_SCREEN", snapshot: currentSnapshot() };
        }
        if (!binding || typeof binding.switchChannel !== "function") {
          return { ok: false, error: "BINDING_UNAVAILABLE", snapshot: currentSnapshot() };
        }
        const res = binding.switchChannel(screen);
        return {
          ok: Boolean(res?.ok),
          error: res?.error,
          action: type,
          snapshot: res?.snapshot || currentSnapshot(),
        };
      }
      case "GO_BACK": {
        if (!binding || typeof binding.goBack !== "function") {
          return { ok: false, error: "BINDING_UNAVAILABLE", snapshot: currentSnapshot() };
        }
        const res = binding.goBack();
        return {
          ok: Boolean(res?.ok),
          error: res?.error,
          action: type,
          snapshot: res?.snapshot || currentSnapshot(),
        };
      }
      default:
        return { ok: false, error: "UNKNOWN_ACTION_TYPE", snapshot: currentSnapshot() };
    }
  }

  return { dispatch };
}
