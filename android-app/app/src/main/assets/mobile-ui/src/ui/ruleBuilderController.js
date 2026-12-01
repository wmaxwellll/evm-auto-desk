const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export function createDefaultRuleDraft(overrides = {}) {
  return {
    id: overrides.id || null,
    name: overrides.name || "Cross-Chain Intent Rule",
    enabled: overrides.enabled ?? true,
    sourceSessionId: overrides.sourceSessionId || "",
    destinationSessionId: overrides.destinationSessionId || "",
    sourceChainId: Number(overrides.sourceChainId ?? 8453),
    destinationChainId: Number(overrides.destinationChainId ?? 42161),
    inputToken: overrides.inputToken || "",
    outputToken: overrides.outputToken || "",
    amountInWei: String(overrides.amountInWei ?? "0"),
    minAmountOutWei: String(overrides.minAmountOutWei ?? "0"),
    deadlineSec: Number(overrides.deadlineSec ?? 300),
    requireUnattended: Boolean(overrides.requireUnattended ?? false),
    maxGasPriceGwei: Number(overrides.maxGasPriceGwei ?? 25),
    trailingStopBps: Number(overrides.trailingStopBps ?? 0),
    takeProfitBps: Number(overrides.takeProfitBps ?? 0),
    autoRevokeOnRisk: Boolean(overrides.autoRevokeOnRisk ?? true),
    deadManSwitchDays: Number(overrides.deadManSwitchDays ?? 0),
  };
}

export function validateRuleDraft(draft = {}) {
  const errors = [];

  if (!draft.name || typeof draft.name !== "string" || draft.name.trim().length === 0) {
    errors.push("Rule name is required");
  }
  if (!draft.sourceSessionId || typeof draft.sourceSessionId !== "string") {
    errors.push("Source session ID is required");
  }
  if (!draft.destinationSessionId || typeof draft.destinationSessionId !== "string") {
    errors.push("Destination session ID is required");
  }
  if (!Number.isInteger(Number(draft.sourceChainId)) || Number(draft.sourceChainId) <= 0) {
    errors.push("Source chain ID must be a positive integer");
  }
  if (!Number.isInteger(Number(draft.destinationChainId)) || Number(draft.destinationChainId) <= 0) {
    errors.push("Destination chain ID must be a positive integer");
  }
  if (!HEX_ADDR_RE.test(String(draft.inputToken || "").trim())) {
    errors.push("Input token must be a valid 20-byte EVM address");
  }
  if (!HEX_ADDR_RE.test(String(draft.outputToken || "").trim())) {
    errors.push("Output token must be a valid 20-byte EVM address");
  }

  try {
    if (BigInt(String(draft.amountInWei ?? "0")) <= 0n) {
      errors.push("amountInWei must be greater than 0");
    }
  } catch {
    errors.push("amountInWei must be a valid integer string");
  }

  try {
    if (BigInt(String(draft.minAmountOutWei ?? "0")) < 0n) {
      errors.push("minAmountOutWei cannot be negative");
    }
  } catch {
    errors.push("minAmountOutWei must be a valid integer string");
  }

  const effectiveDeadlineSec = Number(draft.deadlineSec ?? 300);
  if (!Number.isFinite(effectiveDeadlineSec) || effectiveDeadlineSec <= 0) {
    errors.push("deadlineSec must be greater than 0");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function serializeRuleForUi(draft = {}) {
  const normalized = createDefaultRuleDraft(draft);
  const validation = validateRuleDraft(normalized);
  return {
    ...normalized,
    crossChain: normalized.sourceChainId !== normalized.destinationChainId,
    executionPolicy: normalized.requireUnattended
      ? "UNATTENDED_ONLY"
      : "AUTO_UNATTENDED_OR_FALLBACK",
    validation,
  };
}

export function createRuleBuilderController({
  intentRouter = null,
  initialRules = [],
} = {}) {
  let seq = 0;
  let rules = initialRules.map((item) => serializeRuleForUi(item));

  function saveDraft(draftInput) {
    const validation = validateRuleDraft(draftInput);
    if (!validation.valid) {
      throw new Error(`Invalid rule draft: ${validation.errors.join("; ")}`);
    }

    seq += 1;
    const id = draftInput.id || `rule-${seq}`;
    const record = serializeRuleForUi({
      ...draftInput,
      id,
    });

    const existingIdx = rules.findIndex((r) => r.id === id);
    if (existingIdx >= 0) {
      rules[existingIdx] = record;
    } else {
      rules = [...rules, record];
    }
    return record;
  }

  function setRuleEnabled(ruleId, enabled) {
    const idx = rules.findIndex((r) => r.id === ruleId);
    if (idx < 0) {
      throw new Error(`Rule ${ruleId} not found`);
    }
    rules[idx] = serializeRuleForUi({
      ...rules[idx],
      enabled: Boolean(enabled),
    });
    return rules[idx];
  }

  function listRules() {
    return rules.map((r) => ({ ...r, validation: { ...r.validation, errors: [...r.validation.errors] } }));
  }

  async function triggerRule(ruleId, { dryRun = false, nowMs } = {}) {
    const rule = rules.find((r) => r.id === ruleId);
    if (!rule) {
      throw new Error(`Rule ${ruleId} not found`);
    }
    if (!rule.validation.valid) {
      throw new Error(`Rule ${ruleId} is invalid: ${rule.validation.errors.join("; ")}`);
    }
    if (dryRun) {
      return {
        dryRun: true,
        ruleId: rule.id,
        executionPolicy: rule.executionPolicy,
        payload: {
          sourceSessionId: rule.sourceSessionId,
          destinationSessionId: rule.destinationSessionId,
          sourceChainId: rule.sourceChainId,
          destinationChainId: rule.destinationChainId,
          inputToken: rule.inputToken,
          outputToken: rule.outputToken,
          amountInWei: rule.amountInWei,
          minAmountOutWei: rule.minAmountOutWei,
          deadlineSec: rule.deadlineSec,
          requireUnattended: rule.requireUnattended,
        },
      };
    }
    if (!rule.enabled) {
      throw new Error(`Rule ${ruleId} is disabled`);
    }
    if (!intentRouter || typeof intentRouter.executeCrossWalletTrade !== "function") {
      throw new Error("createRuleBuilderController requires an intentRouter to execute rules");
    }

    return intentRouter.executeCrossWalletTrade({
      sourceSessionId: rule.sourceSessionId,
      destinationSessionId: rule.destinationSessionId,
      sourceChainId: rule.sourceChainId,
      destinationChainId: rule.destinationChainId,
      inputToken: rule.inputToken,
      outputToken: rule.outputToken,
      amountInWei: rule.amountInWei,
      minAmountOutWei: rule.minAmountOutWei,
      deadlineSec: rule.deadlineSec,
      requireUnattended: rule.requireUnattended,
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
  }

  return {
    saveDraft,
    setRuleEnabled,
    listRules,
    triggerRule,
  };
}
