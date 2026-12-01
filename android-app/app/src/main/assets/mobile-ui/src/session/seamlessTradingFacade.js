import { createCrossChainWorkflowRunner } from "./crossChainWorkflowRunner.js";
import {
  ACCOUNT_EXECUTION_MODE,
  GAS_STRATEGY,
  resolveChainAccountMode,
  validateEip7702Authorization,
  buildHumanReadablePermissionSummary,
  enforceSessionPermission,
  planChainGasStrategy,
} from "./sessionKeyEnforcement.js";
import { createCrossChainWorkflowEngine } from "./crossChainWorkflowEngine.js";
import { createRunnerStartController } from "./runnerStartController.js";
import { createInteractiveFallbackQueue } from "./interactiveFallbackQueue.js";
import {
  createWakeLockBarController,
  formatLiveBarNotification,
} from "./wakeLockBarController.js";
import { createExecutionReceiptLedger } from "./executionReceiptLedger.js";
import { createUnattendedTickLoopRunner } from "./unattendedTickLoopRunner.js";
import { createDeviceGuardrailsController } from "./deviceGuardrailsController.js";
import { evaluateLegSessionGuard } from "./sessionKeyEnforcement.js";

export function deriveAppTradingViewState({
  runnerState = null,
  fallbackItems = [],
  wakeLockState = null,
  tickLoopState = null,
  guardrailDecision = null,
  activeRuleCount = 0,
  lastTickSummary = null,
  receiptSummary = null,
  isSyncing = false,
} = {}) {
  const pendingApprovals = Array.isArray(fallbackItems)
    ? fallbackItems.filter((item) => item && item.status === "PENDING_INTERACTIVE_APPROVAL")
    : [];

  const desiredMode = runnerState?.desiredMode || "PAUSED";
  const bridgeStatus = runnerState?.bridgeStatus || "OFFLINE";
  const rawRunnerState = runnerState?.runnerState || "unknown";
  const cmdOk = runnerState?.lastCommandOk;

  let mode = "PAUSED";
  let statusLabel = "Paused";
  let statusDetail = "Automated trading is currently paused.";

  if (isSyncing) {
    mode = "SYNCING";
    statusLabel = "Updating...";
    statusDetail = "Syncing background trading state.";
  } else if (cmdOk === false || (desiredMode === "ACTIVE" && bridgeStatus !== "LIVE")) {
    mode = "NEEDS_ATTENTION";
    statusLabel = desiredMode === "ACTIVE" ? "Starting Engine" : "Needs Attention";
    statusDetail =
      desiredMode === "ACTIVE"
        ? "Waiting for background engine connection."
        : "Background status needs a quick refresh.";
  } else if (bridgeStatus === "LIVE" && rawRunnerState === "running") {
    mode = "ACTIVE";
    statusLabel = "Active";
    statusDetail = "Watching your rules automatically in the background.";
  } else if (desiredMode === "ACTIVE" && rawRunnerState === "running") {
    mode = "ACTIVE";
    statusLabel = "Active";
    statusDetail = "Automated trading is enabled.";
  } else {
    mode = "PAUSED";
    statusLabel = "Paused";
    statusDetail = "Automated trading is paused.";
  }

  const isEnabled = desiredMode === "ACTIVE";
  const resolvedRuleCount = Number(activeRuleCount || 0);
  const wakeLockEnabled = Boolean(wakeLockState?.wakeLockEnabled);
  const wakeLockHeld = Boolean(wakeLockState?.wakeLockHeld);
  const liveBar = formatLiveBarNotification({
    mode,
    wakeLockEnabled,
    wakeLockHeld,
    activeRuleCount: resolvedRuleCount,
    pendingApprovalCount: pendingApprovals.length,
    lastTickSummary,
  });

  return {
    runWorkflowTickCycle: async (opts = {}) => {
      if (!workflowEngine || typeof workflowEngine.listRuns !== "function" || !workflowRunner) {
        return { processed: 0, results: [] };
      }
      const runs = workflowEngine.listRuns() || [];
      const activeRuns = runs.filter(
        (r) =>
          r &&
          (r.status === "RUNNING" ||
            r.status === "PENDING" ||
            r.status === "IN_FLIGHT_BRIDGE" ||
            r.status === "ACTIVE")
      );
      const results = [];
      for (const run of activeRuns) {
        const runId = run.runId || run.id;
        if (!runId) continue;
        const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
        if (receiptLedger && typeof receiptLedger === "object") {
          const recordFn =
            typeof receiptLedger.recordReceipt === "function"
              ? receiptLedger.recordReceipt.bind(receiptLedger)
              : typeof receiptLedger.record === "function"
                ? receiptLedger.record.bind(receiptLedger)
                : typeof receiptLedger.append === "function"
                  ? receiptLedger.append.bind(receiptLedger)
                  : null;
          if (recordFn) {
            await recordFn({
              idempotencyKey: `workflow:${runId}:${out?.snapshot?.status || "tick"}:${out?.snapshot?.activeLegIndex ?? 0}`,
              runId,
              kind: "CROSS_CHAIN_WORKFLOW",
              status: out?.snapshot?.status || "UNKNOWN",
              ok: Boolean(out?.ok || out?.inFlightBridge),
              reasons: out?.reasons || [],
              txHash: out?.txHash || out?.snapshot?.lastTxHash || null,
              timestampMs: typeof nowFn === "function" ? nowFn() : Date.now(),
            });
          }
        }
        results.push({ runId, result: out });
      }
      if (results.length > 0) {
        if (typeof syncWakeContext === "function") await syncWakeContext();
        if (typeof emitView === "function") emitView();
      }
      return { processed: results.length, results };
    },
    mode,
    isEnabled,
    statusLabel,
    statusDetail,
    activeRuleCount: resolvedRuleCount,
    wakeLockEnabled,
    wakeLockHeld,
    tickLoopState: tickLoopState ? { ...tickLoopState } : null,
    guardrailDecision: guardrailDecision
      ? { ...guardrailDecision, reasons: [...(guardrailDecision.reasons || [])] }
      : null,
    lastTickSummary: lastTickSummary ?? null,
    liveBar: { ...liveBar },
    pendingApprovalCount: pendingApprovals.length,
    pendingApprovals,
    receiptSummary: receiptSummary
      ? { ...receiptSummary, byOutcome: { ...(receiptSummary.byOutcome || {}) } }
      : null,
  };
}

export function createSeamlessTradingFacade({
  startController = null,
  fallbackQueue = null,
  wakeLockController = null,
  receiptLedger = null,
  guardrailsController = null,
  guardrailConfig = null,
  tickLoopRunner = null,
  unattendedExecutor = null,
  getRules = null,
  tickIntervalMs = 5000,
  autoStartTickLoop = false,
  wakeLockAdapter = null,
  initialWakeLockEnabled = false,
  getActiveRuleCount = null,
  getLastTickSummary = null,
  bridgeClient = null,
  statusSync = null,
  onExecuteInteractive = null,
  onStateChange = null,
  onLiveBarUpdate = null,
  workflowEngine: injectedWorkflowEngine = null,
  workflowExecuteLeg = null,
  workflowPollBridge = null,
} = {}) {

  const controller =
    startController ||
    createRunnerStartController({
      bridgeClient,
      statusSync,
    });

  const queue =
    fallbackQueue ||
    createInteractiveFallbackQueue({
      onExecuteInteractive,
    });

  const wakeController =
    wakeLockController ||
    createWakeLockBarController({
      wakeLockAdapter,
      initialEnabled: initialWakeLockEnabled,
      onBarUpdate: onLiveBarUpdate,
    });

  const ledger = receiptLedger || createExecutionReceiptLedger();

  const guardrails =
    guardrailsController ||
    createDeviceGuardrailsController(guardrailConfig || {});

  const workflowEngine = injectedWorkflowEngine || createCrossChainWorkflowEngine({
    guardrails: typeof guardrails !== "undefined" ? guardrails : null,
    fallbackQueue: typeof fallbackQueue !== "undefined" ? fallbackQueue : null,
    receiptLedger: typeof receiptLedger !== "undefined" ? receiptLedger : null,
    executeLeg: workflowExecuteLeg,
    pollBridge: workflowPollBridge,
  });

  const listeners = new Set();
  if (typeof onStateChange === "function") {
    listeners.add(onStateChange);
  }

  let syncing = false;
  let loopActive = false;
  let lastRecordedSummary = null;

  function recordTickSummaryIfChanged(summary) {
    if (!summary || summary === lastRecordedSummary) return;
    lastRecordedSummary = summary;
    ledger.record({
      idempotencyKey: `tick-summary:${summary}`,
      outcome: "TICK_SUMMARY",
      mode: "BACKGROUND_LOOP",
      detail: String(summary),
    });
  }

  const facadeRef = {
    runUnattendedBatch: async () => [],
    getViewState: () => currentView,
  };

  const loopRunner =
    tickLoopRunner ||
    createUnattendedTickLoopRunner({
      facade: facadeRef,
      getRules,
      intervalMs: tickIntervalMs,
      onTickComplete: () => {
        void syncWakeContext().then(() => emitView());
      },
    });

  function resolveTickLoopState() {
    if (!loopRunner) return null;
    const raw = typeof loopRunner.getState === "function" ? loopRunner.getState() : {};
    return {
      ...raw,
      active: Boolean(loopActive),
    workflowRunner,
    runWorkflowTickCycle: async (opts = {}) => {
      if (!workflowEngine || typeof workflowEngine.listRuns !== "function" || !workflowRunner) {
        return { processed: 0, results: [] };
      }
      const runs = workflowEngine.listRuns() || [];
      const activeRuns = runs.filter(
        (r) =>
          r &&
          (r.status === "RUNNING" ||
            r.status === "PENDING" ||
            r.status === "IN_FLIGHT_BRIDGE" ||
            r.status === "ACTIVE")
      );
      const results = [];
      for (const run of activeRuns) {
        const runId = run.runId || run.id;
        if (!runId) continue;
        const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
        if (receiptLedger && typeof receiptLedger === "object") {
          const recordFn =
            typeof receiptLedger.recordReceipt === "function"
              ? receiptLedger.recordReceipt.bind(receiptLedger)
              : typeof receiptLedger.record === "function"
                ? receiptLedger.record.bind(receiptLedger)
                : typeof receiptLedger.append === "function"
                  ? receiptLedger.append.bind(receiptLedger)
                  : null;
          if (recordFn) {
            await recordFn({
              idempotencyKey: `workflow:${runId}:${out?.snapshot?.status || "tick"}:${out?.snapshot?.activeLegIndex ?? 0}`,
              runId,
              kind: "CROSS_CHAIN_WORKFLOW",
              status: out?.snapshot?.status || "UNKNOWN",
              ok: Boolean(out?.ok || out?.inFlightBridge),
              reasons: out?.reasons || [],
              txHash: out?.txHash || out?.snapshot?.lastTxHash || null,
              timestampMs: typeof nowFn === "function" ? nowFn() : Date.now(),
            });
          }
        }
        results.push({ runId, result: out });
      }
      if (results.length > 0) {
        if (typeof syncWakeContext === "function") await syncWakeContext();
        if (typeof emitView === "function") emitView();
      }
      return { processed: results.length, results };
    },
    runWorkflowUntilSettledOrPaused: async (runId, opts) => {
      const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
      if (typeof syncWakeContext === "function") await syncWakeContext();
      if (typeof emitView === "function") emitView();
      return out;
    },
  };
  }

  function resolveLastTickSummary() {
    if (typeof getLastTickSummary === "function") {
      const customSummary = getLastTickSummary();
      if (customSummary) return customSummary;
    }
    if (loopRunner && typeof loopRunner.getLastSummary === "function") {
      return loopRunner.getLastSummary();
    }
    return null;
  }

  
  const liveSessionGuard = {
    evaluateLeg: async ({ workflow, leg, nowMs }) => {
      if (typeof evaluateLegSessionGuard === "function") {
        const policy =
          workflow?.sessionPolicy ||
          workflow?.session ||
          (typeof getViewState === "function" ? getViewState()?.sessionPolicy : null) ||
          null;
        if (policy && leg) {
          return evaluateLegSessionGuard({ policy, leg, nowMs });
        }
      }
      if (leg?.requiresApproval === true || leg?.outOfScope === true) {
        return { allowed: false, reasons: ["OUT_OF_SCOPE_LEG"] };
      }
      return { allowed: true };
    },
  };

  const liveGuardrailsAdapter = {
    canExecute: async ({ runId, workflow, nowMs }) => {
      if (guardrails && typeof guardrails.canExecute === "function") {
        return guardrails.canExecute({ runId, workflow, nowMs });
      }
      if (guardrails && typeof guardrails.evaluate === "function") {
        const res = await guardrails.evaluate({ runId, workflow, nowMs });
        if (res && typeof res.allowed === "boolean") return res;
        if (res && res.paused === true) {
          return { allowed: false, reasons: res.reasons || ["GUARDRAILS_PAUSED"] };
        }
      }
      return { allowed: true };
    },
  };

  const workflowRunner = createCrossChainWorkflowRunner({
    workflowEngine,
    sessionGuard: liveSessionGuard,
    guardrails: liveGuardrailsAdapter,
    fallbackQueue: typeof fallbackQueue !== "undefined" ? fallbackQueue : null,
  });
function buildViewSnapshot({ forceNonSyncing = false } = {}) {
    const activeRuleCount =
      typeof getActiveRuleCount === "function" ? Number(getActiveRuleCount() || 0) : 0;
    const lastTickSummary = resolveLastTickSummary();
    recordTickSummaryIfChanged(lastTickSummary);

    return deriveAppTradingViewState({
      runnerState: controller.getState?.() || null,
      fallbackItems: queue.listPending?.() || [],
      wakeLockState: wakeController.getState?.() || null,
      tickLoopState: resolveTickLoopState(),
      guardrailDecision: guardrails.getDecision?.() || null,
      activeRuleCount,
      lastTickSummary,
      receiptSummary: ledger.getSummary?.() || null,
      isSyncing: forceNonSyncing ? false : syncing,
    });
  }

  let currentView = buildViewSnapshot({ forceNonSyncing: true });
  facadeRef.getViewState = () => getViewState();

  function emitView() {
    currentView = buildViewSnapshot();
    for (const fn of listeners) {
      fn(currentView);
    }
    return {
      ...currentView,
      liveBar: { ...currentView.liveBar },
      pendingApprovals: [...currentView.pendingApprovals],
    };
  }

  async function syncWakeContext() {
    const settled = buildViewSnapshot({ forceNonSyncing: true });
    if (typeof wakeController.syncTradingContext === "function") {
      await wakeController.syncTradingContext({
        mode: settled.mode,
        tradingActive: settled.isEnabled,
        activeRuleCount: settled.activeRuleCount,
        pendingApprovalCount: settled.pendingApprovalCount,
        lastTickSummary: settled.lastTickSummary,
      });
    }
  }

  if (typeof controller.subscribe === "function") {
    controller.subscribe(() => {
      emitView();
    });
  }

  if (typeof queue.subscribe === "function") {
    queue.subscribe(() => {
      void syncWakeContext().then(() => emitView());
    });
  }

  if (typeof wakeController.subscribe === "function") {
    wakeController.subscribe(() => {
      emitView();
    });
  }

  if (typeof ledger.subscribe === "function") {
    ledger.subscribe(() => {
      emitView();
    });
  }

  if (typeof guardrails.subscribe === "function") {
    guardrails.subscribe(() => {
      emitView();
    });
  }

  function startUnattendedLoop(opts = {}) {
    if (loopRunner && typeof loopRunner.start === "function") {
      loopActive = true;
      loopRunner.start({ intervalMs: opts.intervalMs ?? tickIntervalMs, ...opts });
      currentView = buildViewSnapshot();
      emitView();
    }
  }

  function stopUnattendedLoop() {
    if (loopRunner && typeof loopRunner.stop === "function") {
      loopActive = false;
      loopRunner.stop();
      currentView = buildViewSnapshot();
      emitView();
    }
  }

  async function runUnattendedTickNow(opts = {}) {
    if (!loopRunner || typeof loopRunner.runNow !== "function") {
      return null;
    }
    const res = await loopRunner.runNow(opts);
    await syncWakeContext();
    emitView();
    return res;
  }

  function getTickLoopState() {
    return resolveTickLoopState();
  }

  function updateDeviceTelemetry(next = {}, nowMs = Date.now()) {
    const decision = guardrails.updateTelemetry(next, nowMs);
    emitView();
    return decision;
  }

  function getGuardrailDecision() {
    return guardrails.getDecision ? guardrails.getDecision() : null;
  }

  async function setAutonomousEnabled(enabled, meta = {}) {
    const nextEnabled = Boolean(enabled);
    syncing = true;
    emitView();
    try {
      await controller.setRunning(nextEnabled, meta);
    } finally {
      syncing = false;
    }

    if (autoStartTickLoop && loopRunner) {
      if (nextEnabled) {
        startUnattendedLoop({ intervalMs: meta.intervalMs ?? tickIntervalMs });
      } else {
        stopUnattendedLoop();
      }
    }

    await syncWakeContext();
    const view = emitView();
    const loopState = resolveTickLoopState();
    return {
      ...view,
      tickLoopState: loopState ? { ...loopState } : view.tickLoopState,
    };
  }

  async function setKeepAwakeEnabled(enabled) {
    if (typeof wakeController.setWakeLockEnabled === "function") {
      await wakeController.setWakeLockEnabled(Boolean(enabled));
    }
    return emitView();
  }

  async function refresh() {
    syncing = true;
    emitView();
    try {
      if (typeof controller.refreshStatus === "function") {
        await controller.refreshStatus();
      }
      if (typeof queue.expireStale === "function") {
        queue.expireStale();
      }
    } finally {
      syncing = false;
    }
    await syncWakeContext();
    return emitView();
  }

  function queueApproval(item) {
    const queued = queue.enqueue(item);
    ledger.record({
      idempotencyKey: queued?.idempotencyKey || item?.idempotencyKey || null,
      ruleId: item?.rule?.id || item?.ruleId || null,
      chainId: item?.rule?.chainId ?? item?.chainId ?? null,
      outcome: "QUEUED_FALLBACK",
      mode: "FALLBACK_QUEUE",
      detail:
        Array.isArray(item?.reasons) && item.reasons.length > 0
          ? item.reasons.join(", ")
          : "Queued for interactive approval",
    });
    void syncWakeContext();
    return emitView();
  }

  async function approveAction(approvalId, opts = {}) {
    const pending = typeof queue.listPending === "function" ? queue.listPending() : [];
    const matched = pending.find(
      (item) => item && (item.id === approvalId || item.idempotencyKey === approvalId),
    );
    const targetId = matched?.id || approvalId;
    const raw = await queue.approve(targetId, {
      executor: onExecuteInteractive || (async () => ({ approved: true })),
      ...(opts || {}),
    });
    const ok = Boolean(raw?.ok ?? raw?.approved ?? raw?.result?.ok ?? (raw && !raw.error));
    const res = raw && typeof raw === "object" ? { ...raw, ok } : { ok };
    ledger.record({
      idempotencyKey: matched?.idempotencyKey || approvalId,
      outcome: ok ? "APPROVED_EXECUTED" : "APPROVAL_FAILED",
      mode: "INTERACTIVE_FALLBACK",
      txHash: res?.result?.txHash || res?.execution?.txHash || res?.txHash || null,
      detail: ok ? "Approved and executed" : res?.error || "Approval failed",
    });
    await syncWakeContext();
    emitView();
    return res;
  }

  function rejectAction(approvalId, reason = "USER_DECLINED") {
    const candidates = [
      ...(typeof queue.listPending === "function" ? queue.listPending() : []),
      ...(typeof queue.getAll === "function" ? queue.getAll() : []),
    ];
    const matched = candidates.find(
      (item) => item && (item.id === approvalId || item.idempotencyKey === approvalId),
    );
    const targetId = matched?.id || approvalId;
    const res = queue.reject(targetId, reason);
    ledger.record({
      idempotencyKey: matched?.idempotencyKey || approvalId,
      outcome: "REJECTED",
      mode: "INTERACTIVE_FALLBACK",
      detail: String(reason || "USER_DECLINED"),
    });
    void syncWakeContext();
    emitView();
    return res;
  }

  async function runUnattendedRule(rule, ctx = {}) {
    const current = getViewState();
    if (!current.isEnabled) {
      const pausedResult = {
        ok: false,
        status: "PAUSED",
        reasons: ["TRADING_PAUSED"],
      };
      ledger.record({
        idempotencyKey: ctx?.idempotencyKey || `paused:${rule?.id || "rule"}`,
        ruleId: rule?.id || null,
        chainId: rule?.chainId ?? null,
        outcome: "SKIPPED_PAUSED",
        mode: "UNATTENDED",
        detail: "Automated trading is paused",
      });
      return pausedResult;
    }

    const decision = guardrails.getDecision?.();
    if (decision && decision.allowUnattended === false) {
      const reasons = decision.reasons?.length ? decision.reasons : ["GUARDRAIL_BLOCKED"];
      ledger.record({
        idempotencyKey:
          ctx?.idempotencyKey || `guardrail:${rule?.id || "rule"}:${ctx?.tick || "0"}`,
        ruleId: rule?.id || null,
        chainId: rule?.chainId ?? null,
        outcome: "GUARDRAIL_BLOCKED",
        mode: "UNATTENDED",
        detail: reasons.join(", "),
      });
      return {
        ok: false,
        status: "GUARDRAIL_BLOCKED",
        reasons,
      };
    }

    const execFn =
      typeof unattendedExecutor === "function"
        ? unattendedExecutor
        : async (r, c) => ({
            ok: false,
            reasons: ["NO_UNATTENDED_EXECUTOR"],
            idempotencyKey: c?.idempotencyKey || `no-exec:${r?.id || "rule"}`,
          });

    const result = await execFn(rule, ctx);
    const key =
      result?.idempotencyKey ||
      ctx?.idempotencyKey ||
      `unattended:${rule?.id || "rule"}:${ctx?.tick || "0"}`;

    if (result?.ok) {
      guardrails.recordTickOutcome?.({ ok: true });
      ledger.record({
        idempotencyKey: key,
        ruleId: rule?.id || null,
        chainId: rule?.chainId ?? null,
        outcome: "EXECUTED_UNATTENDED",
        mode: "UNATTENDED",
        txHash: result?.txHash || result?.execution?.txHash || null,
        detail: result?.detail || "Executed unattended within session scope",
        metadata: { amountInWei: rule?.amountInWei ?? null },
      });
      await syncWakeContext();
      emitView();
      return { ok: true, status: "EXECUTED_UNATTENDED", result };
    }

    const isTransportOrExecError =
      result?.error ||
      (Array.isArray(result?.reasons) &&
        result.reasons.some((reason) =>
          /RPC|NETWORK|TIMEOUT|BUNDLER|PROVIDER|ERROR/i.test(String(reason)),
        ));
    if (isTransportOrExecError) {
      guardrails.recordTickOutcome?.({ ok: false });
    }

    const shouldQueueFallback =
      ctx?.enqueueOnFallback !== false &&
      Array.isArray(result?.reasons) &&
      result.reasons.length > 0;

    if (shouldQueueFallback) {
      queueApproval({
        idempotencyKey: key,
        reasons: result.reasons,
        rule,
      });
      return {
        ok: false,
        status: "QUEUED_FALLBACK",
        reasons: result.reasons,
      };
    }

    ledger.record({
      idempotencyKey: key,
      ruleId: rule?.id || null,
      chainId: rule?.chainId ?? null,
      outcome: "BLOCKED_OUT_OF_SCOPE",
      mode: "UNATTENDED",
      detail: Array.isArray(result?.reasons) ? result.reasons.join(", ") : "Blocked",
    });
    emitView();
    return {
    runWorkflowTickCycle: async (opts = {}) => {
      if (!workflowEngine || typeof workflowEngine.listRuns !== "function" || !workflowRunner) {
        return { processed: 0, results: [] };
      }
      const runs = workflowEngine.listRuns() || [];
      const activeRuns = runs.filter(
        (r) =>
          r &&
          (r.status === "RUNNING" ||
            r.status === "PENDING" ||
            r.status === "IN_FLIGHT_BRIDGE" ||
            r.status === "ACTIVE")
      );
      const results = [];
      for (const run of activeRuns) {
        const runId = run.runId || run.id;
        if (!runId) continue;
        const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
        if (receiptLedger && typeof receiptLedger === "object") {
          const recordFn =
            typeof receiptLedger.recordReceipt === "function"
              ? receiptLedger.recordReceipt.bind(receiptLedger)
              : typeof receiptLedger.record === "function"
                ? receiptLedger.record.bind(receiptLedger)
                : typeof receiptLedger.append === "function"
                  ? receiptLedger.append.bind(receiptLedger)
                  : null;
          if (recordFn) {
            await recordFn({
              idempotencyKey: `workflow:${runId}:${out?.snapshot?.status || "tick"}:${out?.snapshot?.activeLegIndex ?? 0}`,
              runId,
              kind: "CROSS_CHAIN_WORKFLOW",
              status: out?.snapshot?.status || "UNKNOWN",
              ok: Boolean(out?.ok || out?.inFlightBridge),
              reasons: out?.reasons || [],
              txHash: out?.txHash || out?.snapshot?.lastTxHash || null,
              timestampMs: typeof nowFn === "function" ? nowFn() : Date.now(),
            });
          }
        }
        results.push({ runId, result: out });
      }
      if (results.length > 0) {
        if (typeof syncWakeContext === "function") await syncWakeContext();
        if (typeof emitView === "function") emitView();
      }
      return { processed: results.length, results };
    },
      ok: false,
      status: "BLOCKED",
      reasons: result?.reasons || ["BLOCKED"],
    };
  }

  async function runUnattendedBatch(rules = [], ctx = {}) {
    const outcomes = [];
    for (const rule of Array.isArray(rules) ? rules : []) {
      const out = await runUnattendedRule(rule, ctx);
      outcomes.push({ ruleId: rule?.id || null, ...out });
    }
    return outcomes;
  }

  facadeRef.runUnattendedBatch = runUnattendedBatch;

  function getReceipts(filter = {}) {
    return ledger.list?.(filter) || [];
  }

  function startBackgroundSync(opts = {}) {
    if (typeof controller.startSync === "function") {
      controller.startSync(opts);
    }
  }

  function stopBackgroundSync() {
    if (typeof controller.stopSync === "function") {
      controller.stopSync();
    }
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getViewState() {
    const loopState = resolveTickLoopState();
    return {
      workflowRuns: typeof workflowEngine !== "undefined" && workflowEngine && typeof workflowEngine.listRuns === "function" ? workflowEngine.listRuns() : [],
      ...currentView,
      tickLoopState: loopState ? { ...loopState } : currentView.tickLoopState,
      liveBar: { ...currentView.liveBar },
      pendingApprovals: [...currentView.pendingApprovals],
    runWorkflowTickCycle,
  };
  }

  async function recordWorkflowReceipt(runId, result, statusTag) {
    if (!receiptLedger || typeof receiptLedger !== "object") return;
    const recordFn =
      typeof receiptLedger.recordReceipt === "function"
        ? receiptLedger.recordReceipt.bind(receiptLedger)
        : typeof receiptLedger.record === "function"
          ? receiptLedger.record.bind(receiptLedger)
          : typeof receiptLedger.append === "function"
            ? receiptLedger.append.bind(receiptLedger)
            : null;
    if (!recordFn) return;
    await recordFn({
      idempotencyKey: `workflow:${runId}:${statusTag || result?.snapshot?.status || "tick"}:${result?.snapshot?.activeLegIndex ?? 0}`,
      runId,
      kind: "CROSS_CHAIN_WORKFLOW",
      status: statusTag || result?.snapshot?.status || "UNKNOWN",
      ok: Boolean(result?.ok || result?.inFlightBridge),
      reasons: result?.reasons || [],
      txHash: result?.txHash || result?.snapshot?.lastTxHash || null,
      timestampMs: typeof nowFn === "function" ? nowFn() : Date.now(),
    });
  }

  async function runWorkflowTickCycle(opts = {}) {
    if (!workflowEngine || typeof workflowEngine.listRuns !== "function" || !workflowRunner) {
      return { processed: 0, results: [] };
    }
    const runs = workflowEngine.listRuns() || [];
    const activeRuns = runs.filter(
      (r) =>
        r &&
        (r.status === "RUNNING" ||
          r.status === "PENDING" ||
          r.status === "IN_FLIGHT_BRIDGE" ||
          r.status === "ACTIVE")
    );
    const results = [];
    for (const run of activeRuns) {
      const runId = run.runId || run.id;
      if (!runId) continue;
      const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
      await recordWorkflowReceipt(runId, out, out?.snapshot?.status);
      results.push({ runId, result: out });
    }
    if (results.length > 0) {
      if (typeof syncWakeContext === "function") await syncWakeContext();
      if (typeof emitView === "function") emitView();
    }
    return { processed: results.length, results };
  }

  return {
    setAutonomousEnabled,
    setKeepAwakeEnabled,
    startUnattendedLoop,
    stopUnattendedLoop,
    runUnattendedTickNow,
    getTickLoopState,
    updateDeviceTelemetry,
    getGuardrailDecision,
    refresh,
    queueApproval,
    approveAction,
    rejectAction,
    runUnattendedRule,
    runUnattendedBatch,
    getReceipts,
    receiptLedger: ledger,
    startBackgroundSync,
    stopBackgroundSync,
    subscribe,
    getViewState,
    workflowEngine,
    createWorkflowRun: (args) => workflowEngine.createOrGetRun(args),
    advanceWorkflowRun: async (runId) => {
      const out = await workflowEngine.advanceRun(runId);
      if (typeof syncWakeContext === "function") await syncWakeContext();
      if (typeof emitView === "function") emitView();
      return out;
    },
    getWorkflowRun: (runId) => workflowEngine.getRun(runId),
    listWorkflowRuns: () => workflowEngine.listRuns(),
    ACCOUNT_EXECUTION_MODE,
    GAS_STRATEGY,
    resolveChainAccountMode,
    validateEip7702Authorization,
    buildHumanReadablePermissionSummary,
    enforceSessionPermission,
    planChainGasStrategy,
    workflowRunner,
    runWorkflowTickCycle: async (opts = {}) => {
      const activeLedger = typeof receiptLedger !== "undefined" && receiptLedger ? receiptLedger : (typeof ledger !== "undefined" ? ledger : null);
      if (!workflowEngine || typeof workflowEngine.listRuns !== "function" || !workflowRunner) {
        return { processed: 0, results: [] };
      }
      const runs = workflowEngine.listRuns() || [];
      const activeRuns = runs.filter(
        (r) =>
          r &&
          (r.status === "RUNNING" ||
            r.status === "PENDING" ||
            r.status === "IN_FLIGHT_BRIDGE" ||
            r.status === "ACTIVE")
      );
      const results = [];
      for (const run of activeRuns) {
        const runId = run.runId || run.id;
        if (!runId) continue;
        const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
        if (activeLedger && typeof activeLedger === "object") {
          const recordFn =
            typeof activeLedger.recordReceipt === "function"
              ? activeLedger.recordReceipt.bind(activeLedger)
              : typeof activeLedger.record === "function"
                ? activeLedger.record.bind(activeLedger)
                : typeof activeLedger.append === "function"
                  ? activeLedger.append.bind(activeLedger)
                  : null;
          if (recordFn) {
            await recordFn({
              idempotencyKey: `workflow:${runId}:${out?.snapshot?.status || "tick"}:${out?.snapshot?.activeLegIndex ?? 0}`,
              runId,
              kind: "CROSS_CHAIN_WORKFLOW",
              status: out?.snapshot?.status || "UNKNOWN",
              ok: Boolean(out?.ok || out?.inFlightBridge),
              reasons: out?.reasons || [],
              txHash: out?.txHash || out?.snapshot?.lastTxHash || null,
              timestampMs: typeof nowFn === "function" ? nowFn() : Date.now(),
            });
          }
        }
        results.push({ runId, result: out });
      }
      if (results.length > 0) {
        if (typeof syncWakeContext === "function") await syncWakeContext();
        if (typeof emitView === "function") emitView();
      }
      return { processed: results.length, results };
    },
    runWorkflowUntilSettledOrPaused: async (runId, opts) => {
      const out = await workflowRunner.runUntilSettledOrPaused(runId, opts);
      if (typeof syncWakeContext === "function") await syncWakeContext();
      if (typeof emitView === "function") emitView();
      return out;
    },
  };
}
