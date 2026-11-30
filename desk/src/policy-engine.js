function toBigIntSafe(val, fallback = 0n) {
  if (val === undefined || val === null || val === "") return fallback;
  try {
    return BigInt(String(val));
  } catch {
    return fallback;
  }
}

function toNumSafe(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeAddr(addr) {
  return typeof addr === "string" ? addr.trim().toLowerCase() : "";
}

export function evaluateRulePolicy(payload, context = {}) {
  const rule = payload?.rule ?? payload ?? {};
  const runnerState = payload?.runnerState ?? {};
  const dryRun = payload?.dryRun !== undefined ? Boolean(payload.dryRun) : true;

  const nowUnix = toNumSafe(context.nowUnix, Math.floor(Date.now() / 1000));
  const enabled = Boolean(rule.enabled);
  const killed = Boolean(runnerState.killed ?? rule.killed);

  const guardrails = rule.guardrails ?? {};
  const trigger = rule.trigger ?? {};
  const settlement = rule.settlement ?? {};
  const session = rule.session ?? {
    authMode: "local_engine",
    delegationStandard: "none",
    validAfterUnix: 0,
    validUntilUnix: 0,
    allowedChains: rule.chainId ? [Number(rule.chainId)] : [],
    allowedTargets: settlement.routerAddress ? [settlement.routerAddress] : [],
    allowedSelectors: [],
    spendLimitWei: guardrails.hardCapWei ?? "0",
    spentInSessionWei: "0"
  };

  const triggerSpec = rule.triggerSpec ?? {
    kind: "allocation_drift",
    sourceChainId: Number(rule.chainId ?? 11155111),
    comparator: "gte_bps",
    thresholdValue: String(trigger.driftThresholdBps ?? 200),
    rearmSeconds: toNumSafe(guardrails.cooldownSeconds, 300)
  };

  const steps =
    Array.isArray(rule.actionPlan?.steps) && rule.actionPlan.steps.length > 0
      ? rule.actionPlan.steps
      : [
          {
            stepId: "default-spot-swap",
            type: "swap",
            chainId: Number(rule.chainId ?? 11155111),
            targetAddress: settlement.routerAddress ?? "",
            selector: "",
            amountWei: trigger.requestedAmountWei ?? "0",
            maxSlippageBps: toNumSafe(settlement.maxSlippageBps, 100)
          }
        ];

  const hardCapWei = toBigIntSafe(guardrails.hardCapWei, 0n);
  const requestedWei = toBigIntSafe(
    context.requestedAmountWei ?? trigger.requestedAmountWei,
    0n
  );
  const cooldownSeconds = toNumSafe(guardrails.cooldownSeconds, 0);
  const maxExecutionsPerDay = toNumSafe(guardrails.maxExecutionsPerDay, 0);
  const executionsToday = toNumSafe(runnerState.executionsToday, 0);
  const lastExecutionUnix = toNumSafe(runnerState.lastExecutionUnix, 0);

  const checks = [];
  const recordCheck = (name, ok, detail) => {
    checks.push({ name, ok, detail });
  };

  if (killed) {
    recordCheck("kill_switch", false, runnerState.killReason || "killed=true");
    return {
      allowed: false,
      action: "skip",
      reason: "kill_switch_active",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck("kill_switch", true, "not_killed");

  if (!enabled) {
    recordCheck("rule_enabled", false, "rule.enabled=false");
    return {
      allowed: false,
      action: "skip",
      reason: "rule_disabled",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck("rule_enabled", true, "enabled");

  const validAfter = toNumSafe(session.validAfterUnix, 0);
  const validUntil = toNumSafe(
    session.validUntilUnix || guardrails.sessionValidUntilUnix,
    0
  );

  if (validAfter > 0 && nowUnix < validAfter) {
    recordCheck("session_window", false, `now=${nowUnix} < validAfter=${validAfter}`);
    return {
      allowed: false,
      action: "skip",
      reason: "session_not_yet_valid",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }

  if (validUntil > 0 && nowUnix > validUntil) {
    recordCheck("session_window", false, `now=${nowUnix} > validUntil=${validUntil}`);
    return {
      allowed: false,
      action: "skip",
      reason: "session_expired",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck(
    "session_window",
    true,
    validUntil > 0 ? `expires=${validUntil}` : "unbounded_or_local"
  );

  if (cooldownSeconds > 0 && lastExecutionUnix > 0) {
    const elapsed = nowUnix - lastExecutionUnix;
    if (elapsed < cooldownSeconds) {
      recordCheck("cooldown", false, `elapsed=${elapsed}s < ${cooldownSeconds}s`);
      return {
        allowed: false,
        action: "skip",
        reason: "cooldown_active",
        dryRun,
        effectiveAmountWei: "0",
        mode: rule.actionPlan?.mode || "spot_rebalance",
        stepCount: steps.length,
        checks
      };
    }
  }
  recordCheck("cooldown", true, `${cooldownSeconds}s`);

  if (maxExecutionsPerDay > 0 && executionsToday >= maxExecutionsPerDay) {
    recordCheck("daily_limit", false, `${executionsToday}/${maxExecutionsPerDay}`);
    return {
      allowed: false,
      action: "skip",
      reason: "max_executions_per_day_reached",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck("daily_limit", true, `${executionsToday}/${maxExecutionsPerDay}`);

  const spendLimitWei = toBigIntSafe(session.spendLimitWei, hardCapWei);
  const spentInSessionWei = toBigIntSafe(session.spentInSessionWei, 0n);
  const remainingSessionWei =
    spendLimitWei > spentInSessionWei ? spendLimitWei - spentInSessionWei : 0n;

  let effectiveAmountWei = requestedWei;
  if (hardCapWei > 0n && effectiveAmountWei > hardCapWei) {
    effectiveAmountWei = hardCapWei;
  }
  if (
    session.authMode &&
    session.authMode !== "local_engine" &&
    effectiveAmountWei > remainingSessionWei
  ) {
    effectiveAmountWei = remainingSessionWei;
  }

  if (effectiveAmountWei <= 0n) {
    recordCheck("amount_cap", false, "effectiveAmountWei<=0");
    return {
      allowed: false,
      action: "skip",
      reason: "zero_effective_amount",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck("amount_cap", true, `effectiveAmountWei=${effectiveAmountWei.toString()}`);

  const allowedChains = Array.isArray(session.allowedChains)
    ? session.allowedChains.map((c) => Number(c))
    : [];
  const allowedTargets = Array.isArray(session.allowedTargets)
    ? session.allowedTargets.map(normalizeAddr).filter(Boolean)
    : [];
  const allowedSelectors = Array.isArray(session.allowedSelectors)
    ? session.allowedSelectors
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean)
    : [];
  const maxRuleSlippageBps = toNumSafe(settlement.maxSlippageBps, 100);

  for (const step of steps) {
    const stepChain = Number(step.chainId ?? rule.chainId ?? 0);
    if (allowedChains.length > 0 && !allowedChains.includes(stepChain)) {
      recordCheck(
        "step_chain",
        false,
        `chainId=${stepChain} not in [${allowedChains.join(",")}]`
      );
      return {
        allowed: false,
        action: "skip",
        reason: "disallowed_step_chain",
        dryRun,
        effectiveAmountWei: "0",
        mode: rule.actionPlan?.mode || "spot_rebalance",
        stepCount: steps.length,
        checks
      };
    }

    const stepTarget = normalizeAddr(step.targetAddress ?? step.to);
    if (allowedTargets.length > 0 && stepTarget && !allowedTargets.includes(stepTarget)) {
      recordCheck("step_target", false, `target=${stepTarget} not allowlisted`);
      return {
        allowed: false,
        action: "skip",
        reason: "disallowed_step_target",
        dryRun,
        effectiveAmountWei: "0",
        mode: rule.actionPlan?.mode || "spot_rebalance",
        stepCount: steps.length,
        checks
      };
    }

    const stepSelector = step.selector
      ? String(step.selector).trim().toLowerCase()
      : "";
    if (
      allowedSelectors.length > 0 &&
      stepSelector &&
      !allowedSelectors.includes(stepSelector)
    ) {
      recordCheck(
        "step_selector",
        false,
        `selector=${stepSelector} not allowlisted`
      );
      return {
        allowed: false,
        action: "skip",
        reason: "disallowed_step_selector",
        dryRun,
        effectiveAmountWei: "0",
        mode: rule.actionPlan?.mode || "spot_rebalance",
        stepCount: steps.length,
        checks
      };
    }

    const stepSlippageBps = toNumSafe(step.maxSlippageBps, maxRuleSlippageBps);
    if (stepSlippageBps > maxRuleSlippageBps) {
      recordCheck(
        "step_slippage",
        false,
        `slippage=${stepSlippageBps} > ${maxRuleSlippageBps}`
      );
      return {
        allowed: false,
        action: "skip",
        reason: "step_slippage_exceeds_guardrail",
        dryRun,
        effectiveAmountWei: "0",
        mode: rule.actionPlan?.mode || "spot_rebalance",
        stepCount: steps.length,
        checks
      };
    }
  }
  recordCheck("action_plan_steps", true, `validated ${steps.length} step(s)`);

  if (typeof context.triggerMet === "boolean" && !context.triggerMet) {
    recordCheck("trigger_condition", false, `triggerKind=${triggerSpec.kind} not met`);
    return {
      allowed: false,
      action: "skip",
      reason: "trigger_not_met",
      dryRun,
      effectiveAmountWei: "0",
      mode: rule.actionPlan?.mode || "spot_rebalance",
      stepCount: steps.length,
      checks
    };
  }
  recordCheck(
    "trigger_condition",
    true,
    typeof context.triggerMet === "boolean"
      ? "trigger_met"
      : `spec=${triggerSpec.kind}`
  );

  return {
    allowed: true,
    action: dryRun ? "simulate_execute" : "execute",
    reason: dryRun ? "approved_dry_run" : "approved_live",
    dryRun,
    effectiveAmountWei: effectiveAmountWei.toString(),
    mode: rule.actionPlan?.mode || "spot_rebalance",
    stepCount: steps.length,
    checks
  };
}
