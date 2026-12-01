const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const VALID_TRIGGER_KINDS = new Set([
  "PRICE_DROP_PCT",
  "PRICE_RISE_PCT",
  "TRAILING_STOP_PCT",
  "TAKE_PROFIT_PCT",
  "INACTIVITY_SWEEP",
  "EXPLOIT_FLAGGED_SPENDER",
  "SCHEDULE_INTERVAL",
]);
const VALID_ACTION_KINDS = new Set([
  "SWAP",
  "APPROVE",
  "REVOKE_APPROVAL",
  "BRIDGE",
  "SUPPLY",
  "NATIVE_SWEEP",
  "ERC20_SWEEP",
]);

function isValidHexAddress(value) {
  return typeof value === "string" && HEX_ADDR_RE.test(value.trim());
}

function toPositiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function validateRuleDraft(draft = {}) {
  const errors = [];
  const rule = draft && typeof draft === "object" ? draft : {};

  const id = typeof rule.id === "string" ? rule.id.trim() : "";
  const name = typeof rule.name === "string" ? rule.name.trim() : "";
  if (!name) {
    errors.push("Rule name is required");
  }

  const chainId = toPositiveInt(rule.chainId);
  if (!chainId) {
    errors.push("chainId must be a positive integer");
  }

  const triggerKind = typeof rule.trigger?.kind === "string" ? rule.trigger.kind.trim() : "";
  if (!VALID_TRIGGER_KINDS.has(triggerKind)) {
    errors.push(`Unsupported trigger kind: ${triggerKind || "missing"}`);
  }

  const actions = Array.isArray(rule.actions) ? rule.actions : [];
  if (actions.length === 0) {
    errors.push("At least one action step is required");
  }

  actions.forEach((act, idx) => {
    const kind = typeof act?.kind === "string" ? act.kind.trim() : "";
    if (!VALID_ACTION_KINDS.has(kind)) {
      errors.push(`Action[${idx}] has unsupported kind: ${kind || "missing"}`);
    }
    if (act?.target && !isValidHexAddress(act.target)) {
      errors.push(`Action[${idx}] target is not a valid EVM address`);
    }
    if (act?.slippageBps !== undefined) {
      const bps = Number(act.slippageBps);
      if (!Number.isFinite(bps) || bps < 0 || bps > 5000) {
        errors.push(`Action[${idx}] slippageBps must be between 0 and 5000`);
      }
    }
  });

  if (rule.maxGasGwei !== undefined && rule.maxGasGwei !== null) {
    const gasCap = Number(rule.maxGasGwei);
    if (!Number.isFinite(gasCap) || gasCap <= 0) {
      errors.push("maxGasGwei must be greater than 0");
    }
  }

  if (rule.sessionId !== undefined && rule.sessionId !== null && String(rule.sessionId).trim() === "") {
    errors.push("sessionId cannot be empty when provided");
  }

  const normalizedRule = {
    id: id || "rule-draft",
    name: name || "Untitled Rule",
    enabled: rule.enabled !== false,
    chainId: chainId || 8453,
    sessionId: rule.sessionId ? String(rule.sessionId).trim() : null,
    maxGasGwei: rule.maxGasGwei !== undefined && rule.maxGasGwei !== null ? Number(rule.maxGasGwei) : null,
    trigger: {
      kind: VALID_TRIGGER_KINDS.has(triggerKind) ? triggerKind : "PRICE_DROP_PCT",
      params: rule.trigger?.params && typeof rule.trigger.params === "object" ? { ...rule.trigger.params } : {},
    },
    actions: actions.map((act, idx) => ({
      stepId: typeof act?.stepId === "string" && act.stepId.trim() ? act.stepId.trim() : `step-${idx + 1}`,
      kind: VALID_ACTION_KINDS.has(act?.kind) ? act.kind : "SWAP",
      target: act?.target ? String(act.target).trim() : null,
      slippageBps: act?.slippageBps !== undefined ? Number(act.slippageBps) : 50,
      amountWei: act?.amountWei !== undefined ? String(act.amountWei) : "0",
    })),
  };

  return {
    valid: errors.length === 0,
    errors,
    rule: normalizedRule,
  };
}

export function serializeRuleForUi(draft = {}) {
  const check = validateRuleDraft(draft);
  if (!check.valid) {
    throw new Error(`Cannot serialize invalid rule: ${check.errors.join("; ")}`);
  }
  return JSON.stringify(check.rule, null, 2);
}

export function parseSerializedRule(jsonText = "") {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    throw new Error("Serialized rule JSON must be a non-empty string");
  }
  const parsed = JSON.parse(jsonText);
  return validateRuleDraft(parsed);
}
