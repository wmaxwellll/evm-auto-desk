export const WORKFLOW_STATUS = Object.freeze({
  PENDING: "PENDING",
  RUNNING: "RUNNING",
  PAUSED_GUARDRAIL: "PAUSED_GUARDRAIL",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  IN_FLIGHT_BRIDGE: "IN_FLIGHT_BRIDGE",
  COMPLETED: "COMPLETED",
  FAILED_TERMINAL: "FAILED_TERMINAL",
});

export const LEG_STATUS = Object.freeze({
  PENDING: "PENDING",
  EVALUATING: "EVALUATING",
  SUBMITTED: "SUBMITTED",
  IN_FLIGHT_BRIDGE: "IN_FLIGHT_BRIDGE",
  CONFIRMED: "CONFIRMED",
  FALLBACK_QUEUED: "FALLBACK_QUEUED",
  RETRY_BACKOFF: "RETRY_BACKOFF",
  FAILED: "FAILED",
});

const DEFAULT_LEGS = Object.freeze([
  { index: 0, id: "leg1-swap-base", kind: "SWAP", chainId: 8453, toChainId: 8453 },
  { index: 1, id: "leg2-bridge-arb", kind: "BRIDGE", chainId: 8453, toChainId: 42161 },
  { index: 2, id: "leg3-supply-aave", kind: "AAVE_SUPPLY", chainId: 42161, toChainId: 42161 },
]);

export function buildWorkflowId(ruleId, triggerWindowId) {
  return `${ruleId || "rule"}:${triggerWindowId || "win-0"}`;
}

export function buildLegIdempotencyKey(runId, leg) {
  const kindSlug = String(leg.kind || "leg").toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const chainPart =
    leg.kind === "BRIDGE" ? `${leg.chainId}->${leg.toChainId}` : `${leg.chainId}`;
  return `${runId}:leg${leg.index + 1}:${kindSlug}:${chainPart}`;
}

function isTransientError(res) {
  if (!res) return false;
  if (res.transient === true) return true;
  const reasons = Array.isArray(res.reasons) ? res.reasons : [];
  return reasons.some((r) => /RPC|NETWORK|TIMEOUT|BUNDLER|PROVIDER|429|503/i.test(String(r)));
}

function shouldQueueFallback(res) {
  if (!res) return false;
  if (res.requiresApproval === true || res.outOfScope === true) return true;
  const reasons = Array.isArray(res.reasons) ? res.reasons : [];
  return reasons.some((r) =>
    /SPEND_CAP|ALLOWANCE|SCOPE|SLIPPAGE|APPROVAL|CAP_EXCEEDED/i.test(String(r)),
  );
}

export function createCrossChainWorkflowEngine({
  guardrails = null,
  fallbackQueue = null,
  receiptLedger = null,
  executeLeg = null,
  pollBridge = null,
  maxRetriesPerLeg = 2,
  retryBaseDelayMs = 1000,
  bridgeTimeoutMs = 15 * 60 * 1000,
  nowFn = () => Date.now(),
  onChange = null,
} = {}) {
  const runs = new Map();
  const listeners = new Set();
  if (typeof onChange === "function") listeners.add(onChange);

  function cloneRun(run) {
    return {
      ...run,
      legs: run.legs.map((l) => ({ ...l, reasons: [...(l.reasons || [])] })),
    };
  }

  function emit() {
    const snap = listRuns();
    for (const fn of listeners) fn(snap);
  }

  function recordLedger(run, leg, outcome, detail = "", extra = {}) {
    if (!receiptLedger || typeof receiptLedger.record !== "function") return;
    receiptLedger.record({
      idempotencyKey: leg.idempotencyKey,
      ruleId: run.ruleId,
      chainId: leg.chainId,
      outcome,
      mode: "CROSS_CHAIN_WORKFLOW",
      txHash: leg.txHash || null,
      detail,
      metadata: {
        runId: run.runId,
        legId: leg.id,
        legKind: leg.kind,
        amountIn: leg.amountIn ?? null,
        amountOut: leg.amountOut ?? null,
        ...extra,
      },
    });
  }

  function createOrGetRun({ rule, triggerWindowId, initialAmountIn, metadata = {} }) {
    const nowMs = Number(nowFn());
    const runId = buildWorkflowId(rule?.id, triggerWindowId);
    if (runs.has(runId)) {
      return cloneRun(runs.get(runId));
    }

    const legs = DEFAULT_LEGS.map((def, idx) => {
      const leg = {
        ...def,
        idempotencyKey: "",
        status: LEG_STATUS.PENDING,
        amountIn: idx === 0 ? String(initialAmountIn ?? rule?.amountInWei ?? "0") : null,
        amountOut: null,
        txHash: null,
        bridgeTxHash: null,
        destinationTxHash: null,
        attempts: 0,
        nextRetryAtMs: null,
        bridgeStartedAtMs: null,
        reasons: [],
        error: null,
        updatedAtMs: nowMs,
      };
      leg.idempotencyKey = buildLegIdempotencyKey(runId, leg);
      return leg;
    });

    const run = {
      runId,
      ruleId: rule?.id || "rule",
      rule: rule ? { ...rule } : null,
      triggerWindowId: triggerWindowId || "win-0",
      status: WORKFLOW_STATUS.PENDING,
      activeLegIndex: 0,
      metadata: { ...metadata },
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      legs,
    };

    runs.set(runId, run);
    emit();
    return cloneRun(run);
  }

  function refreshWorkflowStatus(run, nowMs) {
    const allConfirmed = run.legs.every((l) => l.status === LEG_STATUS.CONFIRMED);
    if (allConfirmed) {
      run.status = WORKFLOW_STATUS.COMPLETED;
      run.updatedAtMs = nowMs;
      return;
    }
    const anyFailed = run.legs.some((l) => l.status === LEG_STATUS.FAILED);
    if (anyFailed) {
      run.status = WORKFLOW_STATUS.FAILED_TERMINAL;
      run.updatedAtMs = nowMs;
      return;
    }
    const activeLeg = run.legs[run.activeLegIndex];
    if (activeLeg?.status === LEG_STATUS.FALLBACK_QUEUED) {
      run.status = WORKFLOW_STATUS.AWAITING_APPROVAL;
    } else if (activeLeg?.status === LEG_STATUS.IN_FLIGHT_BRIDGE) {
      run.status = WORKFLOW_STATUS.IN_FLIGHT_BRIDGE;
    } else if (run.status !== WORKFLOW_STATUS.PAUSED_GUARDRAIL) {
      run.status = WORKFLOW_STATUS.RUNNING;
    }
    run.updatedAtMs = nowMs;
  }

  function queueLegFallback(run, leg, reasons, nowMs) {
    const cleanReasons = Array.isArray(reasons) && reasons.length > 0 ? reasons : ["OUT_OF_SCOPE"];
    leg.status = LEG_STATUS.FALLBACK_QUEUED;
    leg.reasons = [...cleanReasons];
    leg.updatedAtMs = nowMs;
    run.status = WORKFLOW_STATUS.AWAITING_APPROVAL;
    run.updatedAtMs = nowMs;

    if (fallbackQueue && typeof fallbackQueue.enqueue === "function") {
      fallbackQueue.enqueue({
        id: leg.idempotencyKey,
        idempotencyKey: leg.idempotencyKey,
        tickId: run.triggerWindowId,
        reasons: cleanReasons,
        rule: {
          ...(run.rule || {}),
          chainId: leg.chainId,
          toChainId: leg.toChainId,
          legId: leg.id,
          legKind: leg.kind,
          amountInWei: leg.amountIn,
          runId: run.runId,
        },
      });
    }

    recordLedger(run, leg, "QUEUED_FALLBACK", cleanReasons.join(", "));
  }

  async function advanceRun(runId) {
    const nowMs = Number(nowFn());
    const run = runs.get(runId);
    if (!run) return { ok: false, error: "WORKFLOW_NOT_FOUND" };

    if (
      run.status === WORKFLOW_STATUS.COMPLETED ||
      run.status === WORKFLOW_STATUS.FAILED_TERMINAL
    ) {
      return { ok: true, run: cloneRun(run) };
    }

    const activeLeg = run.legs[run.activeLegIndex];
    if (!activeLeg) {
      refreshWorkflowStatus(run, nowMs);
      emit();
      return { ok: true, run: cloneRun(run) };
    }

    if (activeLeg.status === LEG_STATUS.FALLBACK_QUEUED) {
      run.status = WORKFLOW_STATUS.AWAITING_APPROVAL;
      run.updatedAtMs = nowMs;
      emit();
      return { ok: true, status: run.status, run: cloneRun(run) };
    }

    if (
      activeLeg.status === LEG_STATUS.RETRY_BACKOFF &&
      activeLeg.nextRetryAtMs &&
      nowMs < activeLeg.nextRetryAtMs
    ) {
      run.status = WORKFLOW_STATUS.RUNNING;
      run.updatedAtMs = nowMs;
      emit();
      return { ok: true, status: run.status, run: cloneRun(run) };
    }

    const decision = guardrails?.getDecision ? guardrails.getDecision() : null;
    if (decision && decision.allowUnattended === false) {
      const reasons = decision.reasons?.length ? decision.reasons : ["GUARDRAIL_BLOCKED"];
      run.status = WORKFLOW_STATUS.PAUSED_GUARDRAIL;
      run.updatedAtMs = nowMs;
      recordLedger(run, activeLeg, "GUARDRAIL_BLOCKED", reasons.join(", "));
      emit();
      return { ok: false, status: WORKFLOW_STATUS.PAUSED_GUARDRAIL, reasons, run: cloneRun(run) };
    }

    if (activeLeg.status === LEG_STATUS.IN_FLIGHT_BRIDGE) {
      if (typeof pollBridge !== "function") {
        return { ok: true, status: WORKFLOW_STATUS.IN_FLIGHT_BRIDGE, run: cloneRun(run) };
      }
      const bridgeState = await pollBridge({ run: cloneRun(run), leg: { ...activeLeg }, nowMs });
      if (bridgeState?.settled) {
        activeLeg.status = LEG_STATUS.CONFIRMED;
        activeLeg.destinationTxHash = bridgeState.destinationTxHash || activeLeg.destinationTxHash;
        activeLeg.amountOut = String(bridgeState.amountOut ?? activeLeg.amountIn ?? "0");
        activeLeg.error = null;
        activeLeg.updatedAtMs = nowMs;
        recordLedger(run, activeLeg, "EXECUTED_UNATTENDED", "Bridge settled on destination chain");

        if (run.activeLegIndex + 1 < run.legs.length) {
          const nextLeg = run.legs[run.activeLegIndex + 1];
          nextLeg.amountIn = activeLeg.amountOut;
          nextLeg.updatedAtMs = nowMs;
          run.activeLegIndex += 1;
        }
        refreshWorkflowStatus(run, nowMs);
        emit();
        return { ok: true, run: cloneRun(run) };
      }

      if (activeLeg.bridgeStartedAtMs && nowMs - activeLeg.bridgeStartedAtMs > bridgeTimeoutMs) {
        activeLeg.status = LEG_STATUS.FAILED;
        activeLeg.error = "BRIDGE_TIMEOUT";
        run.status = WORKFLOW_STATUS.FAILED_TERMINAL;
        run.updatedAtMs = nowMs;
        recordLedger(run, activeLeg, "BRIDGE_DELAYED", "Bridge exceeded timeout window");
        emit();
        return { ok: false, error: "BRIDGE_TIMEOUT", run: cloneRun(run) };
      }

      run.status = WORKFLOW_STATUS.IN_FLIGHT_BRIDGE;
      run.updatedAtMs = nowMs;
      emit();
      return { ok: true, status: WORKFLOW_STATUS.IN_FLIGHT_BRIDGE, run: cloneRun(run) };
    }

    if (typeof executeLeg !== "function") {
      return { ok: false, error: "NO_LEG_EXECUTOR", run: cloneRun(run) };
    }

    activeLeg.status = LEG_STATUS.EVALUATING;
    activeLeg.attempts += 1;
    activeLeg.updatedAtMs = nowMs;
    run.status = WORKFLOW_STATUS.RUNNING;
    emit();

    activeLeg.status = LEG_STATUS.SUBMITTED;
    activeLeg.updatedAtMs = nowMs;

    const execRes = await executeLeg({
      run: cloneRun(run),
      leg: { ...activeLeg },
      amountIn: activeLeg.amountIn,
      nowMs,
    });

    if (execRes?.ok) {
      activeLeg.txHash = execRes.txHash || activeLeg.txHash;
      activeLeg.error = null;
      activeLeg.reasons = [];
      activeLeg.updatedAtMs = nowMs;
      guardrails?.recordTickOutcome?.({ ok: true });

      if (execRes.inFlightBridge || activeLeg.kind === "BRIDGE") {
        activeLeg.status = LEG_STATUS.IN_FLIGHT_BRIDGE;
        activeLeg.bridgeTxHash = execRes.txHash || activeLeg.txHash;
        activeLeg.bridgeStartedAtMs = activeLeg.bridgeStartedAtMs || nowMs;
        run.status = WORKFLOW_STATUS.IN_FLIGHT_BRIDGE;
        recordLedger(run, activeLeg, "IN_FLIGHT_BRIDGE", "Bridge initiated on origin chain");
        emit();
        return { ok: true, status: WORKFLOW_STATUS.IN_FLIGHT_BRIDGE, run: cloneRun(run) };
      }

      activeLeg.status = LEG_STATUS.CONFIRMED;
      activeLeg.amountOut = String(execRes.amountOut ?? activeLeg.amountIn ?? "0");
      recordLedger(run, activeLeg, "EXECUTED_UNATTENDED", `${activeLeg.kind} confirmed`);

      if (run.activeLegIndex + 1 < run.legs.length) {
        const nextLeg = run.legs[run.activeLegIndex + 1];
        nextLeg.amountIn = activeLeg.amountOut;
        nextLeg.updatedAtMs = nowMs;
        run.activeLegIndex += 1;
      }

      refreshWorkflowStatus(run, nowMs);
      emit();
      return { ok: true, run: cloneRun(run) };
    }

    if (isTransientError(execRes)) {
      guardrails?.recordTickOutcome?.({ ok: false });
      if (activeLeg.attempts <= maxRetriesPerLeg) {
        activeLeg.status = LEG_STATUS.RETRY_BACKOFF;
        activeLeg.nextRetryAtMs = nowMs + retryBaseDelayMs * activeLeg.attempts;
        activeLeg.error = execRes?.error || "TRANSIENT_FAILURE";
        run.status = WORKFLOW_STATUS.RUNNING;
        recordLedger(run, activeLeg, "RETRY_BACKOFF", activeLeg.error);
        emit();
        return { ok: false, status: LEG_STATUS.RETRY_BACKOFF, run: cloneRun(run) };
      }
    }

    if (shouldQueueFallback(execRes)) {
      queueLegFallback(run, activeLeg, execRes?.reasons || ["FALLBACK_REQUIRED"], nowMs);
      emit();
      return {
        ok: false,
        status: WORKFLOW_STATUS.AWAITING_APPROVAL,
        reasons: activeLeg.reasons,
        run: cloneRun(run),
      };
    }

    activeLeg.status = LEG_STATUS.FAILED;
    activeLeg.error = execRes?.error || (execRes?.reasons || []).join(", ") || "LEG_FAILED";
    run.status = WORKFLOW_STATUS.FAILED_TERMINAL;
    run.updatedAtMs = nowMs;
    recordLedger(run, activeLeg, "FAILED", activeLeg.error);
    emit();
    return { ok: false, error: activeLeg.error, run: cloneRun(run) };
  }

  async function resolveFallbackForLeg(idempotencyKey, { approved, executionResult = null, reason = "USER_REJECTED" } = {}) {
    const nowMs = Number(nowFn());
    for (const run of runs.values()) {
      const legIndex = run.legs.findIndex((l) => l.idempotencyKey === idempotencyKey);
      if (legIndex === -1) continue;

      const leg = run.legs[legIndex];
      run.activeLegIndex = legIndex;

      if (!approved) {
        leg.status = LEG_STATUS.FAILED;
        leg.error = reason || "USER_REJECTED";
        leg.updatedAtMs = nowMs;
        run.status = WORKFLOW_STATUS.FAILED_TERMINAL;
        run.updatedAtMs = nowMs;
        recordLedger(run, leg, "REJECTED", leg.error);
        emit();
        return { ok: false, status: WORKFLOW_STATUS.FAILED_TERMINAL, run: cloneRun(run) };
      }

      const outAmt = String(executionResult?.amountOut ?? leg.amountIn ?? "0");
      leg.txHash = executionResult?.txHash || leg.txHash;
      leg.reasons = [];
      leg.error = null;
      leg.updatedAtMs = nowMs;

      if (executionResult?.inFlightBridge || leg.kind === "BRIDGE") {
        leg.status = LEG_STATUS.IN_FLIGHT_BRIDGE;
        leg.bridgeTxHash = leg.txHash;
        leg.bridgeStartedAtMs = leg.bridgeStartedAtMs || nowMs;
        run.status = WORKFLOW_STATUS.IN_FLIGHT_BRIDGE;
        recordLedger(run, leg, "APPROVED_EXECUTED", "Approved bridge initiated");
      } else {
        leg.status = LEG_STATUS.CONFIRMED;
        leg.amountOut = outAmt;
        recordLedger(run, leg, "APPROVED_EXECUTED", "Approved and confirmed");
        if (legIndex + 1 < run.legs.length) {
          const nextLeg = run.legs[legIndex + 1];
          nextLeg.amountIn = outAmt;
          nextLeg.updatedAtMs = nowMs;
          run.activeLegIndex = legIndex + 1;
        }
        refreshWorkflowStatus(run, nowMs);
      }

      emit();
      return { ok: true, run: cloneRun(run) };
    }

    return { ok: false, error: "LEG_FOR_KEY_NOT_FOUND" };
  }

  function getRun(runId) {
    const found = runs.get(runId);
    return found ? cloneRun(found) : null;
  }

  function listRuns() {
    return Array.from(runs.values()).map(cloneRun);
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    createOrGetRun,
    advanceRun,
    resolveFallbackForLeg,
    getRun,
    listRuns,
    subscribe,
  };
}
