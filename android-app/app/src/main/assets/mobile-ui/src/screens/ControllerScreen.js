import { saveExecutionStateToStorage, loadExecutionStateFromStorage, defaultMemoryStorage } from "../state/executionStateStore.js";
import { runBoundedRuleTick } from "../engine/backgroundRuleRunner.js";
import { retryUnwindRun } from "../../../engine-core/src/workflows/crossChainWorkflowEngine.js";
import { createAuditEntry, appendAuditEntry, summarizeAuditJournal } from "../session/executionAuditJournal.js";
import React from "react";
import { SafeAreaView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { CNTRL_COLORS, CNTRL_SPACING } from "../theme/cntrlTheme";
import CntrlStatusCard from "../components/CntrlStatusCard";
import CntrlControlBar from "../components/CntrlControlBar";
import CntrlPerpSimCard from "../components/CntrlPerpSimCard";

const DEFAULT_RULE_TYPES = ["PRICE_DROP_PCT", "GAS_CEILING", "TRAILING_STOP"];
const DEFAULT_TTL_OPTIONS = ["1h", "24h", "7d"];

function formatCountdownHms(totalSec) {
  if (typeof totalSec !== "number" || Number.isNaN(totalSec)) {
    return null;
  }
  const safeSec = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(safeSec / 3600);
  const minutes = Math.floor((safeSec % 3600) / 60);
  const seconds = safeSec % 60;
  return [hours, minutes, seconds]
    .map((unit) => String(unit).padStart(2, "0"))
    .join(":");
}

export default function ControllerScreen({
  cardState,
  onSelectRuleType,
  onSelectTtlKey,
  onResetState,
  onRefresh,
  onRequestSession,
  onRenewSession,
  onRevokeSession,
  onToggleLiveDispatch,
  onRunSwapPlan,
  onConfirmLiveDispatch,
  onCancelLiveDispatch,
}) {
  const ruleTypes = Array.isArray(cardState?.ruleTypes) ? cardState.ruleTypes : DEFAULT_RULE_TYPES;
  const selectedRuleType = cardState?.selectedRuleType ?? "PRICE_DROP_PCT";
  const ttlOptions = Array.isArray(cardState?.ttlOptions) ? cardState.ttlOptions : DEFAULT_TTL_OPTIONS;
  const selectedTtlKey = cardState?.selectedTtlKey ?? "24h";
  const ruleEval = cardState?.ruleEval;
  const sessionState = cardState?.sessionState;
  const sessionValidation = cardState?.sessionValidation;
  const planOutcome = cardState?.planOutcome;
  const encodedCalls = Array.isArray(planOutcome?.encodedCalls) ? planOutcome.encodedCalls : [];
  const liveDispatch = Boolean(cardState?.liveDispatch);
  const workflowRun = cardState?.workflowRun ?? null;
  const isLocalFallbackSession = cardState?.sessionState?.status === "wallet_connected_local_policy";
  const pendingLive = cardState?.pendingLiveDispatch ?? null;

  const quote = cardState?.quote ?? {};
  const amountInFormatted = quote.amountInFormatted ?? "0.000250";
  const expectedOutFormatted = quote.expectedOutFormatted ?? "Awaiting quoter";
  const amountOutMinimumFormatted = quote.amountOutMinimumFormatted ?? "Awaiting quoter";
  const maxSlippageBps = Number(cardState?.controls?.maxSlippageBps ?? 100);
  const slippagePctLabel = `${(maxSlippageBps / 100).toFixed(2)}%`;

  const formattedHms = formatCountdownHms(sessionValidation?.remainingSec);
  const ttlLabel = sessionValidation?.expired
    ? "EXPIRED (00:00:00)"
    : formattedHms
      ? `${formattedHms} left`
      : "No expiry";

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.stack}>
        <CntrlStatusCard card={cardState} />
        <CntrlControlBar card={cardState} onUpdated={onRefresh} />

        <View style={styles.evalBox}>
          <Text style={styles.evalLabel}>
            ACTIVE RULE: {cardState?.activeRuleName ?? selectedRuleType}
          </Text>
          <View style={styles.btnGroup}>
            {ruleTypes.map((type) => {
              const active = type === selectedRuleType;
              return (
                <TouchableOpacity
                  key={type}
                  style={[styles.pillBtn, active && styles.pillBtnActive]}
                  onPress={() => onSelectRuleType?.(type)}
                >
                  <Text style={styles.actionText}>{type}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {ruleEval ? (
          <View style={styles.evalBox}>
            <Text style={styles.evalLabel}>RULE EVALUATOR ({selectedRuleType})</Text>
            <Text style={styles.evalStatus}>
              {ruleEval.matched ? "MATCHED" : "NOT MATCHED"} — {ruleEval.reason}
            </Text>
          </View>
        ) : null}

        <View style={styles.evalBox}>
          <View style={styles.row}>
            <Text style={styles.evalLabel}>SESSION PERMISSION ({sessionState?.mode ?? "erc-7715"})</Text>
            <View style={styles.btnGroup}>
              <TouchableOpacity style={styles.secondaryBtn} onPress={onResetState}>
                <Text style={styles.actionText}>RESET</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondaryBtn} onPress={onRevokeSession}>
                <Text style={styles.actionText}>REVOKE</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondaryBtn} onPress={onRenewSession}>
                <Text style={styles.actionText}>RENEW ({selectedTtlKey})</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.actionBtn} onPress={onRequestSession}>
                <Text style={styles.actionText}>REQUEST ({selectedTtlKey})</Text>
              </TouchableOpacity>
            </View>
          </View>
          <View style={styles.btnGroup}>
            {ttlOptions.map((ttlKey) => {
              const active = ttlKey === selectedTtlKey;
              return (
                <TouchableOpacity
                  key={ttlKey}
                  style={[styles.pillBtn, active && styles.pillBtnActive]}
                  onPress={() => onSelectTtlKey?.(ttlKey)}
                >
                  <Text style={styles.actionText}>TTL {ttlKey}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <Text style={styles.evalStatus}>
            Status: {sessionState?.status ?? "draft"} · TTL: {ttlLabel}
          </Text>
          <Text style={styles.evalHint}>
            Account: {sessionState?.account ?? "none"} · Guard: {sessionValidation?.reason ?? "unknown"}
          </Text>
          {sessionState?.renewedAt ? (
            <Text style={styles.evalHint}>Renewed at: {sessionState.renewedAt}</Text>
          ) : null}
          {sessionState?.revokedAt ? (
            <Text style={styles.evalHint}>Revoked at: {sessionState.revokedAt}</Text>
          ) : null}
          {sessionState?.lastError ? (
            <Text style={styles.evalHint}>{sessionState.lastError}</Text>
          ) : null}
        </View>

        <View style={styles.evalBox}>
          <View style={styles.row}>
            <Text style={styles.evalLabel}>
              EXECUTION ({liveDispatch ? "LIVE SENDCALLS" : "DRY-RUN"})
            </Text>
            <View style={styles.btnGroup}>
              <TouchableOpacity style={styles.secondaryBtn} onPress={onToggleLiveDispatch}>
                <Text style={styles.actionText}>
                  {liveDispatch ? "SET DRY-RUN" : "SET LIVE"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.actionBtn} onPress={onRunSwapPlan}>
                <Text style={styles.actionText}>
                  {liveDispatch ? "SEND CALLS" : "PREVIEW DRY-RUN"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.quoteBox}>
            <Text style={styles.quoteLine}>
              In: {amountInFormatted} · Expected Out: {expectedOutFormatted}
            </Text>
            <Text style={styles.quoteLine}>
              Min Out: {amountOutMinimumFormatted} · Max Slippage: {maxSlippageBps} bps ({slippagePctLabel})
            </Text>
          </View>

          {planOutcome ? (
            <>
              <Text style={styles.evalStatus}>
                {planOutcome.preflight?.allowed ? "ALLOWED" : "BLOCKED"} [{planOutcome.preflight?.stage}] ·
                Mode: {planOutcome.mode}
              </Text>
              <Text style={styles.evalHint}>{planOutcome.preflight?.reason}</Text>
              {planOutcome.txHash ? (
                <Text style={styles.evalHint} numberOfLines={1}>
                  Ref/Hash: {planOutcome.txHash}
                </Text>
              ) : null}
              {encodedCalls.length > 0 ? (
                <View style={styles.callsList}>
                  {encodedCalls.map((call, idx) => (
                    <View key={`${call.to}-${idx}`} style={styles.callItem}>
                      <Text style={styles.callTitle} numberOfLines={1}>
                        Call #{idx + 1}: {call.description || "Encoded call"}
                      </Text>
                      <Text style={styles.callMeta} numberOfLines={1}>
                        To: {call.to} · Value: {call.valueWei} wei
                      </Text>
                      <Text style={styles.callHex} selectable>
                        Data: {call.data}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </>
          ) : (
            <Text style={styles.evalHint}>
              Tap PREVIEW DRY-RUN to encode calldata and check rule + session guards.
            </Text>
          )}
        </View>

        {pendingLive ? (
          <View style={styles.confirmDispatchBox}>
            <Text style={styles.confirmDispatchTitle}>
              CONFIRM LIVE WALLET_SENDCALLS DISPATCH
            </Text>
            <Text style={styles.confirmDispatchRow}>
              Rule: {pendingLive.ruleName} ({pendingLive.actionType})
            </Text>
            <Text style={styles.confirmDispatchRow}>
              Chain ID: {pendingLive.chainId} • Gas: {pendingLive.gasGwei} Gwei
            </Text>
            <Text style={styles.confirmDispatchRow}>
              Target: {pendingLive.targetContract}
            </Text>
            <Text style={styles.confirmDispatchRow}>
              Amount In: {pendingLive.amountInFormatted} • Min Out: {pendingLive.amountOutMinimumFormatted} ({pendingLive.maxSlippageBps} bps)
            </Text>
            {pendingLive.isLocalFallback ? (
              <Text style={styles.confirmDispatchWarn}>
                Warning: Local-only session policy active; wallet will prompt for standard signature approval.
              </Text>
            ) : null}
            <View style={styles.confirmDispatchActions}>
              <TouchableOpacity
                style={styles.cancelDispatchBtn}
                onPress={onCancelLiveDispatch}
              >
                <Text style={styles.cancelDispatchText}>CANCEL</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.approveDispatchBtn}
                onPress={onConfirmLiveDispatch}
              >
                <Text style={styles.approveDispatchText}>SIGN & DISPATCH</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {isLocalFallbackSession ? (
          <View style={styles.localPolicyWarningBox}>
            <Text style={styles.localPolicyWarningTitle}>
              LOCAL-ONLY SESSION POLICY (NO WALLET ERC-7715 GRANT)
            </Text>
            <Text style={styles.localPolicyWarningText}>
              Wallet did not return an ERC-7715 permission grant. Spend caps, target allowlists, and expiry are checked locally before dispatch—use a smart account or wallet supporting ERC-7715 for wallet-enforced constraints.
            </Text>
          </View>
        ) : null}

        {workflowRun ? (
          <View style={styles.evalBox}>
            <Text style={styles.evalLabel}>
              WORKFLOW RUN ({workflowRun.status.toUpperCase()}) · STEP {workflowRun.currentStepIndex + 1}/{workflowRun.steps.length || 1}
            </Text>
            {workflowRun.steps.map((step) => (
              <View key={`wf-${step.index}-${step.kind}`} style={styles.callItem}>
                <Text style={styles.callTitle} numberOfLines={1}>
                  #{step.index + 1} {step.kind} (Chain {step.chainId ?? "—"}) · {step.status.toUpperCase()}
                </Text>
                {step.txRef ? (
                  <Text style={styles.callMeta} numberOfLines={1}>
                    Ref: {step.txRef}
                  </Text>
                ) : null}
                {step.error ? (
                  <Text style={styles.callMeta} numberOfLines={1}>
                    Guard/Err: {step.error}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}

        {cardState?.perpSim ? <CntrlPerpSimCard perpSim={cardState.perpSim} /> : null}
      
      <View style={{ marginTop: 12, padding: 10, borderRadius: 8, backgroundColor: "#111827" }}>
        <Text style={{ color: "#f8fafc", fontWeight: "600", fontSize: 12 }}>
          Non-Custodial Desk Notice (Google Play Policy Compliant)
        </Text>
        <Text style={{ color: "#94a3b8", fontSize: 11, marginTop: 4 }}>
          Keys never leave your connected wallet. No seed phrases or raw private keys are generated, imported, or stored. Automated execution requires explicit wallet permissions or local-policy confirmation.
        </Text>
        <Text style={{ color: "#cbd5e1", fontSize: 11, marginTop: 6 }}>
          Recent Audit Events: {Array.isArray(props?.auditEvents) ? props.auditEvents.length : 0}
        </Text>
      </View>
</View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  confirmDispatchBox: {
    borderWidth: 1,
    borderColor: CNTRL_COLORS.blue || "#3b82f6",
    backgroundColor: "rgba(59, 130, 246, 0.14)",
    borderRadius: 8,
    padding: CNTRL_SPACING.sm || 10,
    marginBottom: CNTRL_SPACING.sm || 10,
    gap: 5,
  },
  confirmDispatchTitle: {
    color: CNTRL_COLORS.textPrimary || "#f8fafc",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  confirmDispatchRow: {
    color: CNTRL_COLORS.textSecondary || "#cbd5e1",
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  confirmDispatchWarn: {
    color: CNTRL_COLORS.amber || "#fbbf24",
    fontSize: 11,
    fontWeight: "600",
  },
  confirmDispatchActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 6,
  },
  cancelDispatchBtn: {
    borderWidth: 1,
    borderColor: CNTRL_COLORS.border || "#334155",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  cancelDispatchText: {
    color: CNTRL_COLORS.textSecondary || "#cbd5e1",
    fontSize: 11,
    fontWeight: "700",
  },
  approveDispatchBtn: {
    backgroundColor: CNTRL_COLORS.green || "#10b981",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 6,
  },
  approveDispatchText: {
    color: "#04130b",
    fontSize: 11,
    fontWeight: "800",
  },
  localPolicyWarningBox: {
    borderWidth: 1,
    borderColor: CNTRL_COLORS.amber || "#f59e0b",
    backgroundColor: "rgba(245, 158, 11, 0.12)",
    borderRadius: 8,
    padding: CNTRL_SPACING.sm || 10,
    marginBottom: CNTRL_SPACING.sm || 10,
    gap: 4,
  },
  localPolicyWarningTitle: {
    color: CNTRL_COLORS.amber || "#fbbf24",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  localPolicyWarningText: {
    color: CNTRL_COLORS.textPrimary || "#f8fafc",
    fontSize: 12,
    lineHeight: 17,
  },
  screen: {
    flex: 1,
    backgroundColor: CNTRL_COLORS.bg,
    padding: CNTRL_SPACING.md,
  },
  stack: {
    gap: CNTRL_SPACING.md,
  },
  evalBox: {
    backgroundColor: CNTRL_COLORS.surface,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: CNTRL_SPACING.sm,
    gap: 6,
  },
  quoteBox: {
    backgroundColor: CNTRL_COLORS.bg,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
    gap: 3,
  },
  quoteLine: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  btnGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  evalLabel: {
    flex: 1,
    color: CNTRL_COLORS.textSecondary,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  evalStatus: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 12,
  },
  evalHint: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 11,
  },
  callsList: {
    gap: 6,
    marginTop: 2,
  },
  callItem: {
    backgroundColor: CNTRL_COLORS.bg,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
    gap: 2,
  },
  callTitle: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 11,
    fontWeight: "700",
  },
  callMeta: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 10,
    fontVariant: ["tabular-nums"],
  },
  callHex: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 10,
    fontFamily: "monospace",
  },
  pillBtn: {
    backgroundColor: CNTRL_COLORS.bg,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  pillBtnActive: {
    backgroundColor: CNTRL_COLORS.blue,
    borderColor: CNTRL_COLORS.blue,
  },
  secondaryBtn: {
    backgroundColor: CNTRL_COLORS.surfaceElevated ?? CNTRL_COLORS.border,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  actionBtn: {
    backgroundColor: CNTRL_COLORS.blue,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  actionText: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
});

export function buildConfirmationState({
  plan = {},
  rule = {},
  session = null,
  market = {},
  simulation = null,
  auditEntries = [],
  nowMs = Date.now(),
} = {}) {
  const preview = typeof buildIntentPreview === "function"
    ? buildIntentPreview({ plan, rule, session, market, simulation, nowMs })
    : { plan, rule, session, market, simulation, nowMs };

  const summary = typeof summarizeAuditJournal === "function"
    ? summarizeAuditJournal(auditEntries)
    : { total: Array.isArray(auditEntries) ? auditEntries.length : 0 };

  return {
    preview,
    auditEntries: Array.isArray(auditEntries) ? auditEntries : [],
    auditSummary: summary,
  };
}

export function recordConfirmationDecision({
  decision = "confirmed",
  plan = {},
  rule = {},
  session = null,
  reason = null,
  auditEntries = [],
  nowMs = Date.now(),
} = {}) {
  const allowed = decision === "confirmed" || decision === "approved";
  const entry = typeof createAuditEntry === "function"
    ? createAuditEntry({
        eventType: allowed ? "confirmation_approved" : "confirmation_rejected",
        stage: "user_confirmation",
        allowed,
        reason: reason || (allowed ? "User approved execution intent preview" : "User rejected execution intent preview"),
        ruleId: rule?.id || rule?.ruleId || plan?.ruleId || "unknown-rule",
        chainId: Number(plan?.chainId ?? session?.chainId ?? 0),
        txRef: plan?.txRef ?? null,
        metadata: {
          walletId: session?.walletId ?? null,
          targetContract: plan?.targetContract ?? plan?.to ?? null,
          valueWei: String(plan?.valueWei ?? "0"),
        },
        nowMs,
      })
    : {
        eventType: allowed ? "confirmation_approved" : "confirmation_rejected",
        allowed,
        reason: reason || decision,
        timestampMs: nowMs,
      };

  const nextAuditEntries = typeof appendAuditEntry === "function"
    ? appendAuditEntry(auditEntries, entry)
    : [...(Array.isArray(auditEntries) ? auditEntries : []), entry];

  return { entry, auditEntries: nextAuditEntries };
}

export async function retryConfirmationRecovery({
  run,
  compensateStepFn = null,
  auditEntries = [],
  nowMs = Date.now(),
} = {}) {
  if (!run || typeof run !== "object") {
    return {
      ok: false,
      run: null,
      status: "invalid_run",
      auditEntries: Array.isArray(auditEntries) ? auditEntries : [],
      auditSummary: typeof summarizeAuditJournal === "function" ? summarizeAuditJournal(auditEntries) : null,
    };
  }

  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const ruleId = run.ruleId || "recovery-rule";

  if (typeof createAuditEntry === "function" && typeof appendAuditEntry === "function") {
    nextAudit = appendAuditEntry(
      nextAudit,
      createAuditEntry({
        eventType: "confirmation_recovery_requested",
        stage: "ui_recovery",
        allowed: true,
        reason: `UI triggered unwind recovery for run ${run.runId} (${run.status})`,
        ruleId,
        chainId: Number(run.chainId ?? 0),
        metadata: { runId: run.runId, priorStatus: run.status },
        nowMs,
      })
    );
  }

  const outcome = await retryUnwindRun({
    run,
    compensateStepFn,
    auditEntries: nextAudit,
    nowMs,
  });

  const finalAudit = Array.isArray(outcome?.auditEntries) ? outcome.auditEntries : nextAudit;
  const auditSummary = typeof summarizeAuditJournal === "function"
    ? summarizeAuditJournal(finalAudit)
    : { total: finalAudit.length };

  return {
    ok: Boolean(outcome?.recovered),
    run: outcome?.run ?? run,
    status: outcome?.status ?? run.status,
    auditEntries: finalAudit,
    auditSummary,
  };
}

export async function executeControllerRuleTick({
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
  const outcome = await runBoundedRuleTick({
    rules,
    telemetryByRule,
    defaultTelemetry,
    maxMarketAgeMs,
    maxTriggersPerTick,
    maxIterations,
    nowMs,
    onTrigger,
    auditEntries,
  });

  const nextAudit = Array.isArray(outcome?.auditEntries)
    ? outcome.auditEntries
    : Array.isArray(auditEntries)
      ? auditEntries
      : [];

  const auditSummary = typeof summarizeAuditJournal === "function"
    ? summarizeAuditJournal(nextAudit)
    : { total: nextAudit.length };

  return {
    ...outcome,
    auditEntries: nextAudit,
    auditSummary,
  };
}

export async function persistControllerExecutionState({
  storage = defaultMemoryStorage,
  runs = [],
  highWaterMarks = {},
  maxRuns = 100,
  nowMs = Date.now(),
} = {}) {
  return saveExecutionStateToStorage(storage, {
    runs,
    highWaterMarks,
    maxRuns,
    nowMs,
  });
}

export async function restoreControllerExecutionState({
  storage = defaultMemoryStorage,
  maxRuns = 100,
  auditEntries = [],
  nowMs = Date.now(),
} = {}) {
  const state = await loadExecutionStateFromStorage(storage, { maxRuns });
  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];

  if (typeof createAuditEntry === "function" && typeof appendAuditEntry === "function") {
    nextAudit = appendAuditEntry(
      nextAudit,
      createAuditEntry({
        eventType: "controller_state_restored",
        stage: "state_persistence",
        allowed: true,
        reason: `Restored ${state.runs.length} workflow run(s) and ${Object.keys(state.highWaterMarks || {}).length} high-water mark(s)`,
        ruleId: "controller-state",
        chainId: 0,
        metadata: {
          runCount: state.runs.length,
          hwmCount: Object.keys(state.highWaterMarks || {}).length,
        },
        nowMs,
      })
    );
  }

  const auditSummary = typeof summarizeAuditJournal === "function"
    ? summarizeAuditJournal(nextAudit)
    : { total: nextAudit.length };

  return {
    ...state,
    auditEntries: nextAudit,
    auditSummary,
  };
}
