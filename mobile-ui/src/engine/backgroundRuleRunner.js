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
    evaluatedCount: count,
    triggeredCount: triggered.length,
    haltedByCap,
    triggered,
    results,
    auditEntries: nextAudit,
  };
}
