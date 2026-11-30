import { evaluateAutoRevokeAllowances, evaluateInactivitySweepRule } from "./safetyFirewallEvaluator.js";
import { evaluateBracketAndGasRule } from "./bracketAndGasRuleEngine.js";
import { createAuditEntry, appendAuditEntry } from "../session/executionAuditJournal.js";

export function isMarketTelemetryStale(telemetry = {}, maxMarketAgeMs = 60_000, nowMs = Date.now()) {
  const limit = Number(maxMarketAgeMs);
  if (!Number.isFinite(limit) || limit <= 0) {
    return { stale: false, ageMs: null, maxMarketAgeMs: limit, reason: "no_staleness_window" };
  }

  const tsRaw =
    telemetry?.updatedAtMs ??
    telemetry?.timestampMs ??
    telemetry?.lastUpdatedAtMs ??
    null;

  if (tsRaw === null || tsRaw === undefined || !Number.isFinite(Number(tsRaw))) {
    return {
      stale: true,
      ageMs: null,
      maxMarketAgeMs: limit,
      reason: "missing_market_timestamp",
    };
  }

  const ageMs = Math.max(0, Number(nowMs) - Number(tsRaw));
  const stale = ageMs > limit;
  return {
    stale,
    ageMs,
    maxMarketAgeMs: limit,
    reason: stale
      ? `market_stale_${ageMs}ms_gt_${limit}ms`
      : `market_fresh_${ageMs}ms_lte_${limit}ms`,
  };
}

export async function runBoundedRuleTick({
  rules = [],
  telemetryByRule = {},
  defaultTelemetry = {},
  maxMarketAgeMs = 60_000,
  maxTriggersPerTick = 3,
  maxIterations = 50,
  nowMs = Date.now(),
  onTrigger = null,
  auditEntries = [],
} = {}) {
  const __fwTickInput = (typeof arguments !== "undefined" && arguments[0] && typeof arguments[0] === "object" ? arguments[0] : {});
  const ruleList = Array.isArray(rules) ? rules : [];
  const capPerTick = Math.max(0, Math.floor(Number(maxTriggersPerTick) || 0));
  const iterLimit = Math.max(1, Math.min(ruleList.length || 1, Math.floor(Number(maxIterations) || 50)));

  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const results = [];
  const triggered = [];
  let haltedByCap = false;

  const count = Math.min(ruleList.length, iterLimit);
  for (let i = 0; i < count; i++) {
    const rule = ruleList[i] || {};
    const ruleId = rule?.id || rule?.ruleId || `rule-${i}`;
    const telemetry =
      telemetryByRule?.[ruleId] ??
      telemetryByRule?.[rule?.symbol] ??
      defaultTelemetry ??
      {};

    const staleCheck = isMarketTelemetryStale(telemetry, maxMarketAgeMs, nowMs);
    if (staleCheck.stale) {
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "background_rule_stale_circuit_breaker",
          stage: "background_runner",
          allowed: false,
          reason: staleCheck.reason,
          ruleId,
          chainId: Number(rule?.chainId ?? telemetry?.chainId ?? 0),
          metadata: { ageMs: staleCheck.ageMs, maxMarketAgeMs: staleCheck.maxMarketAgeMs },
          nowMs,
        })
      );
      results.push({
        ruleId,
        status: "stale_blocked",
        matched: false,
        reason: staleCheck.reason,
        staleCheck,
      });
      continue;
    }

    if (triggered.length >= capPerTick) {
      haltedByCap = true;
      results.push({
        ruleId,
        status: "capped_for_tick",
        matched: false,
        reason: `tick_trigger_cap_${capPerTick}_reached`,
      });
      continue;
    }

    const evalRes = evaluateBracketAndGasRule(rule, telemetry, nowMs);
    if (evalRes.matched) {
      let dispatchOutcome = { ok: true };
      if (typeof onTrigger === "function") {
        dispatchOutcome = (await onTrigger({ rule, telemetry, evaluation: evalRes, nowMs })) ?? { ok: true };
      }
      triggered.push({
        ruleId,
        signal: evalRes.signal,
        stage: evalRes.stage,
        reason: evalRes.reason,
        outcome: dispatchOutcome,
      });
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "background_rule_triggered",
          stage: "background_runner",
          allowed: true,
          reason: evalRes.reason,
          ruleId,
          chainId: Number(rule?.chainId ?? telemetry?.chainId ?? 0),
          metadata: { signal: evalRes.signal, stage: evalRes.stage },
          nowMs,
        })
      );
      results.push({
        ruleId,
        status: "triggered",
        matched: true,
        signal: evalRes.signal,
        reason: evalRes.reason,
        outcome: dispatchOutcome,
      });
    } else {
      results.push({
        ruleId,
        status: evalRes.blockedByGas ? "gas_blocked" : "idle",
        matched: false,
        reason: evalRes.reason,
      });
    }
  }

  return {
    ...(() => {
      const __fw = evaluateFirewallForTick({
        nowMs: __fwTickInput.nowMs,
        maxTriggersPerTick: __fwTickInput.maxTriggersPerTick,
        existingTriggerCount: (typeof triggeredCount !== "undefined" ? triggeredCount : 0),
        rules: __fwTickInput.rules,
        telemetryByRule: __fwTickInput.telemetryByRule,
        allowances: __fwTickInput.allowances,
        flaggedSpenders: __fwTickInput.flaggedSpenders,
        inactivityRule: __fwTickInput.inactivityRule,
      });
      return {
        triggeredCount: __fw.triggersUsed,
        haltedByCap: (typeof haltedByCap !== "undefined" ? haltedByCap : false) || __fw.haltedByCap,
        firewallAlerts: __fw.firewallAlerts,
        firewallActions: __fw.firewallActions,
      };
    })(),
    evaluatedCount: count,
    triggeredCount: triggered.length,
    haltedByCap,
    triggered,
    results,
    auditEntries: nextAudit,
  };
}

function evaluateFirewallForTick({
  nowMs = Date.now(),
  maxTriggersPerTick = 3,
  existingTriggerCount = 0,
  rules = [],
  telemetryByRule = {},
  allowances = [],
  flaggedSpenders = [],
  inactivityRule = null,
} = {}) {
  const cap = Number.isFinite(Number(maxTriggersPerTick)) && Number(maxTriggersPerTick) >= 0
    ? Number(maxTriggersPerTick)
    : Number.POSITIVE_INFINITY;
  let triggersUsed = Number(existingTriggerCount) || 0;
  let haltedByCap = false;
  const firewallAlerts = [];
  const firewallActions = [];

  const mergedFlagged = new Set(
    (Array.isArray(flaggedSpenders) ? flaggedSpenders : []).map((a) => String(a).toLowerCase())
  );
  for (const r of Array.isArray(rules) ? rules : []) {
    if (Array.isArray(r?.flaggedSpenders)) {
      for (const addr of r.flaggedSpenders) mergedFlagged.add(String(addr).toLowerCase());
    }
    if (r?.type === "AUTO_REVOKE" && Array.isArray(r?.spenders)) {
      for (const addr of r.spenders) mergedFlagged.add(String(addr).toLowerCase());
    }
  }

  const revokeEval = evaluateAutoRevokeAllowances({
    allowances,
    flaggedSpenders: [...mergedFlagged],
  });

  if (revokeEval.shouldRevoke) {
    for (const rev of revokeEval.revocations) {
      if (triggersUsed >= cap) {
        haltedByCap = true;
        break;
      }
      triggersUsed += 1;
      firewallActions.push(rev);
    }
    firewallAlerts.push({
      kind: "AUTO_REVOKE",
      count: revokeEval.revocations.length,
      queued: firewallActions.filter((a) => a.kind === "REVOKE_ALLOWANCE").length,
    });
  }

  const candidateInactivityRules = [];
  if (inactivityRule && typeof inactivityRule === "object") {
    candidateInactivityRules.push(inactivityRule);
  }
  for (const r of Array.isArray(rules) ? rules : []) {
    if (r?.type === "DEAD_MANS_SWITCH" || r?.type === "INACTIVITY_SWEEP" || r?.inactivitySweep) {
      candidateInactivityRules.push({
        ...(r.inactivitySweep || r),
        ruleId: r.id || r.ruleId || "inactivity_rule",
        chainId: r.chainId ?? r.inactivitySweep?.chainId ?? null,
      });
    }
  }

  for (const cfg of candidateInactivityRules) {
    const telemetry = cfg.ruleId && telemetryByRule?.[cfg.ruleId] ? telemetryByRule[cfg.ruleId] : {};
    const lastActivityAtMs =
      cfg.lastActivityAtMs ?? telemetry.lastActivityAtMs ?? cfg.lastActiveAtMs ?? null;
    const sweepRes = evaluateInactivitySweepRule({
      account: cfg.account ?? telemetry.account ?? null,
      chainId: cfg.chainId ?? null,
      lastActivityAtMs,
      inactivityThresholdMs: cfg.inactivityThresholdMs,
      nowMs,
      sweepDestination: cfg.sweepDestination,
      balances: cfg.balances ?? telemetry.balances ?? [],
    });

    if (sweepRes.triggered) {
      if (triggersUsed >= cap) {
        haltedByCap = true;
        break;
      }
      triggersUsed += 1;
      firewallActions.push({
        kind: "INACTIVITY_SWEEP",
        ruleId: cfg.ruleId || "inactivity_rule",
        chainId: cfg.chainId ?? null,
        sweepDestination: sweepRes.sweepDestination,
        sweepActions: sweepRes.sweepActions,
        elapsedMs: sweepRes.elapsedMs,
      });
      firewallAlerts.push({
        kind: "INACTIVITY_SWEEP",
        ruleId: cfg.ruleId || "inactivity_rule",
        sweepCount: sweepRes.sweepActions.length,
      });
    }
  }

  return {
    triggersUsed,
    haltedByCap,
    firewallAlerts,
    firewallActions,
  };
}
