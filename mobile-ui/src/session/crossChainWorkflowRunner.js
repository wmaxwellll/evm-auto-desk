import { WORKFLOW_STATUS, LEG_STATUS } from "./crossChainWorkflowEngine.js";

export function createCrossChainWorkflowRunner({
  workflowEngine,
  sessionGuard = null,
  guardrails = null,
  fallbackQueue = null,
  nowFn = () => Date.now(),
  maxStepsPerRun = 16,
} = {}) {
  if (!workflowEngine) {
    throw new Error("workflowEngine is required");
  }

  async function runUntilSettledOrPaused(runId, { maxSteps = maxStepsPerRun } = {}) {
    let steps = 0;
    let lastSnapshot = workflowEngine.getRun(runId);
    if (!lastSnapshot) {
      return { ok: false, error: "WORKFLOW_NOT_FOUND", runId, snapshot: null };
    }

    while (steps < maxSteps) {
      steps += 1;
      const current = workflowEngine.getRun(runId);
      if (!current) {
        return { ok: false, error: "WORKFLOW_NOT_FOUND", runId, snapshot: null };
      }

      if (
        current.status === WORKFLOW_STATUS.COMPLETED ||
        current.status === WORKFLOW_STATUS.FAILED ||
        current.status === WORKFLOW_STATUS.AWAITING_APPROVAL
      ) {
        return {
          ok: current.status === WORKFLOW_STATUS.COMPLETED || current.status === WORKFLOW_STATUS.AWAITING_APPROVAL,
          steps,
          snapshot: current,
        };
      }

      if (guardrails && typeof guardrails.canExecute === "function") {
        const g = await guardrails.canExecute({ runId, workflow: current, nowMs: nowFn() });
        if (g && g.allowed === false) {
          return {
            ok: false,
            pausedByGuardrails: true,
            reasons: g.reasons || ["GUARDRAILS_PAUSED"],
            steps,
            snapshot: current,
          };
        }
      }

      const activeLeg = current.legs?.[current.activeLegIndex] || null;
      if (
        activeLeg &&
        activeLeg.status === LEG_STATUS.PENDING &&
        sessionGuard &&
        typeof sessionGuard.evaluateLeg === "function"
      ) {
        const guardRes = await sessionGuard.evaluateLeg({
          workflow: current,
          leg: activeLeg,
          nowMs: nowFn(),
        });
        if (guardRes && guardRes.allowed === false) {
          const item = {
            idempotencyKey: activeLeg.idempotencyKey || `${runId}:leg${current.activeLegIndex + 1}`,
            runId,
            legIndex: current.activeLegIndex,
            chainId: activeLeg.chainId,
            reasons: guardRes.reasons || ["SESSION_GUARD_BLOCKED"],
            createdAtMs: nowFn(),
          };
          if (fallbackQueue && typeof fallbackQueue.enqueue === "function") {
            await fallbackQueue.enqueue(item);
          }
          return {
            ok: false,
            queuedForApproval: true,
            fallbackItem: item,
            reasons: item.reasons,
            steps,
            snapshot: workflowEngine.getRun(runId),
          };
        }
      }

      const prevLegIdx = current.activeLegIndex;
      const prevLegStatus = activeLeg?.status;
      const prevStatus = current.status;

      lastSnapshot = await workflowEngine.advanceRun(runId);
      if (!lastSnapshot) break;

      const nextActiveLeg = lastSnapshot.legs?.[lastSnapshot.activeLegIndex] || null;
      const progressed =
        lastSnapshot.status !== prevStatus ||
        lastSnapshot.activeLegIndex !== prevLegIdx ||
        nextActiveLeg?.status !== prevLegStatus;

      if (
        lastSnapshot.status === WORKFLOW_STATUS.IN_FLIGHT_BRIDGE &&
        (!progressed || prevStatus === WORKFLOW_STATUS.IN_FLIGHT_BRIDGE)
      ) {
        return {
          ok: true,
          inFlightBridge: true,
          steps,
          snapshot: lastSnapshot,
        };
      }
    }

    return {
      ok: true,
      steps,
      snapshot: workflowEngine.getRun(runId),
    };
  }

  return {
    runUntilSettledOrPaused,
  };
}
