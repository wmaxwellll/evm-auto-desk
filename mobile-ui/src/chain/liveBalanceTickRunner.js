function resolveBalanceRawForRule(rule, chainResult) {
  if (!chainResult) return "0";
  const asset = String(rule?.asset || rule?.symbol || "NATIVE").trim().toUpperCase();
  if (asset === "NATIVE" || asset === "ETH" || asset === "EGLD") {
    return String(chainResult.nativeBalanceRaw ?? "0");
  }
  const tokenMap = chainResult.tokens && typeof chainResult.tokens === "object" ? chainResult.tokens : {};
  const exact = tokenMap[rule.asset] ?? tokenMap[asset];
  return String(exact ?? "0");
}

function defaultEvaluateRules({
  rules = [],
  maxTokenSlots = 1,
  activeSlots = [],
  lastExecutedAtByRule = {},
  nowMs = Date.now(),
}) {
  const usedSlots = Array.isArray(activeSlots) ? activeSlots.length : 0;
  let availableSlots = Math.max(0, Number(maxTokenSlots ?? 0) - usedSlots);
  const selected = [];
  const queuedOrSkipped = [];

  for (const rule of rules) {
    if (!rule || rule.enabled === false) {
      queuedOrSkipped.push({ ruleId: rule?.id, reason: "RULE_DISABLED" });
      continue;
    }
    const bal = BigInt(String(rule.currentBalanceRaw ?? "0"));
    const threshold = BigInt(String(rule.thresholdRaw ?? "0"));
    if (bal >= threshold) {
      queuedOrSkipped.push({ ruleId: rule.id, reason: "BALANCE_ABOVE_THRESHOLD" });
      continue;
    }
    const cooldownMs = Number(rule.cooldownMs ?? 0);
    const lastExec = Number(lastExecutedAtByRule[rule.id] ?? 0);
    if (cooldownMs > 0 && lastExec > 0 && Number(nowMs) - lastExec < cooldownMs) {
      queuedOrSkipped.push({ ruleId: rule.id, reason: "COOLDOWN_ACTIVE" });
      continue;
    }
    if (availableSlots <= 0) {
      queuedOrSkipped.push({ ruleId: rule.id, reason: "NO_SLOTS_AVAILABLE" });
      continue;
    }
    availableSlots -= 1;
    selected.push({
      ruleId: rule.id,
      chainId: rule.chainId,
      asset: rule.asset,
      amountRaw: String(rule.topUpAmountRaw ?? "0"),
      maxHoldMs: Number(rule.maxHoldMs ?? 0),
      cooldownMs,
    });
  }

  return {
    selected,
    queuedOrSkipped,
    totalQualifying: selected.length + queuedOrSkipped.filter((q) => q.reason === "NO_SLOTS_AVAILABLE" || q.reason === "COOLDOWN_ACTIVE").length,
  };
}

export function createLiveBalanceTickRunner({
  poller,
  deckState,
  binding,
  topUpController = null,
  evaluateRules = null,
  onExecuteTopUp = null,
  activeSlots = [],
  lastExecutedAtByRule = {},
  activeHoldStartedAtByRule = {},
} = {}) {
  if (!poller || typeof poller.pollAll !== "function") {
    throw new Error("poller with pollAll() is required");
  }
  if (!deckState || typeof deckState.getState !== "function") {
    throw new Error("deckState with getState() is required");
  }
  if (!binding || typeof binding.onTick !== "function") {
    throw new Error("binding with onTick() is required");
  }

  const runEvaluator =
    typeof evaluateRules === "function"
      ? evaluateRules
      : topUpController && typeof topUpController.evaluateRules === "function"
        ? (args) => topUpController.evaluateRules(args)
        : defaultEvaluateRules;

  let currentActiveSlots = Array.isArray(activeSlots) ? [...activeSlots] : [];
  let executedAtMap = { ...lastExecutedAtByRule };
  let holdStartedMap = { ...activeHoldStartedAtByRule };

  async function runTick({
    nowMs = Date.now(),
    trades = [],
    receipts = [],
    overrideBridgeStatus = null,
  } = {}) {
    const ts = Number(nowMs);
    const pollSnapshot = await poller.pollAll(ts);
    const deckSnap = deckState.getState();

    const chainById = new Map(
      (pollSnapshot.chains || []).map((c) => [Number(c.chainId), c]),
    );

    const ruleInputs = (deckSnap.rules || []).map((rule) => {
      const chainResult = chainById.get(Number(rule.chainId));
      return {
        ...rule,
        currentBalanceRaw: resolveBalanceRawForRule(rule, chainResult),
      };
    });

    const plan = deckSnap.paused
      ? {
          selected: [],
          queuedOrSkipped: ruleInputs.map((r) => ({ ruleId: r.id, reason: "DECK_PAUSED" })),
          totalQualifying: 0,
        }
      : runEvaluator({
          rules: ruleInputs,
          maxTokenSlots: deckSnap.maxTokenSlots,
          activeSlots: currentActiveSlots,
          lastExecutedAtByRule: executedAtMap,
          activeHoldStartedAtByRule: holdStartedMap,
          nowMs: ts,
        });

    const triggeredActions = [];
    for (const item of plan.selected || []) {
      executedAtMap[item.ruleId] = ts;
      if (!holdStartedMap[item.ruleId]) {
        holdStartedMap[item.ruleId] = ts;
      }
      if (!currentActiveSlots.some((s) => s.ruleId === item.ruleId)) {
        currentActiveSlots.push({
          ruleId: item.ruleId,
          chainId: item.chainId,
          openedAtMs: ts,
        });
      }
      if (typeof onExecuteTopUp === "function") {
        const execRes = await onExecuteTopUp(item, { pollSnapshot, deckSnap, nowMs: ts });
        triggeredActions.push({ ruleId: item.ruleId, item, result: execRes });
      } else {
        triggeredActions.push({ ruleId: item.ruleId, item, result: null });
      }
    }

    const bridgeStatus = overrideBridgeStatus || pollSnapshot.bridgeStatus;
    const deckSnapshot = binding.onTick({
      trades,
      receipts,
      bridgeStatus,
      nowMs: ts,
    });

    return {
      nowMs: ts,
      pollSnapshot,
      plan,
      triggeredActions,
      deckSnapshot,
      activeSlots: [...currentActiveSlots],
    };
  }

  return {
    runTick,
    getActiveSlots: () => [...currentActiveSlots],
  };
}
