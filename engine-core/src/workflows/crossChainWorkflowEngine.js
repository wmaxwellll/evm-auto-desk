import { evaluateExecutionPolicy } from "../policy/policyEnforcer.js";
import { createAuditEntry, appendAuditEntry } from "../../../mobile-ui/src/session/executionAuditJournal.js";
import { simulateJsonRpcCall, pollJsonRpcReceipt, enforceJsonRpcFeeCeiling, broadcastJsonRpcRawTransaction } from "../../../mobile-ui/src/rpc/jsonRpcExecutionAdapter.js";

export function createWorkflowRun({
  runId,
  ruleId,
  idempotencyKey = null,
  createdAtMs = Date.now(),
  steps = [],
  auditEntries = [],
} = {}) {
  return {
    runId: runId || `wf-${createdAtMs}`,
    ruleId: ruleId || "unknown-rule",
    idempotencyKey,
    status: "running",
    currentStepIndex: 0,
    createdAt: new Date(createdAtMs).toISOString(),
    updatedAt: new Date(createdAtMs).toISOString(),
    auditEntries: Array.isArray(auditEntries) ? [...auditEntries] : [],
    steps: steps.map((step, index) => ({
      index,
      kind: step?.kind || "STEP",
      chainId: Number(step?.chainId ?? 0),
      destinationChainId:
        step?.destinationChainId != null ? Number(step.destinationChainId) : Number(step?.chainId ?? 0),
      to: step?.to || "",
      valueWei: String(step?.valueWei ?? "0"),
      data: step?.data || "0x",
      expectedOutWei:
        step?.expectedOutWei != null && step?.expectedOutWei !== ""
          ? String(step.expectedOutWei)
          : null,
      amountOutMinimumWei:
        step?.amountOutMinimumWei != null && step?.amountOutMinimumWei !== ""
          ? String(step.amountOutMinimumWei)
          : null,
      maxSlippageBps:
        step?.maxSlippageBps != null && step?.maxSlippageBps !== ""
          ? Number(step.maxSlippageBps)
          : null,
      status: step?.status || "pending",
      settlementStatus: step?.settlementStatus || (step?.status === "completed" ? "settled" : "unsettled"),
      sourceTxHash: step?.sourceTxHash ?? step?.txRef ?? null,
      destTxHash: step?.destTxHash ?? null,
      settledAtMs: step?.settledAtMs ?? null,
      txRef: step?.txRef ?? null,
      error: step?.error ?? null,
    })),
  };
}

export function recordLegReceipt(run, stepIndex, { sourceTxHash = null, destTxHash = null, settlementStatus = "in_flight", nowMs = Date.now() } = {}) {
  if (!run || !Array.isArray(run.steps) || !run.steps[stepIndex]) {
    throw new Error(`Invalid stepIndex ${stepIndex} for receipt update`);
  }
  const nextSteps = run.steps.map((s, idx) => {
    if (idx !== stepIndex) return { ...s };
    return {
      ...s,
      sourceTxHash: sourceTxHash ?? s.sourceTxHash ?? s.txRef ?? null,
      destTxHash: destTxHash ?? s.destTxHash ?? null,
      settlementStatus,
      settledAtMs: settlementStatus === "settled" ? nowMs : s.settledAtMs,
    };
  });
  return {
    ...run,
    steps: nextSteps,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export async function advanceWorkflowRun({
  run,
  rule = {},
  session = null,
  market = {},
  nowMs = Date.now(),
  maxMarketAgeMs = 60000,
  dispatchStepFn = null,
  rpcRequestFn = null,
  simulateOnRpc = false,
  enforceFeeCeiling = false,
  maxGasGwei = null,
  broadcastOnRpc = false,
  signStepFn = null,
  pollReceipt = false,
  pollReceiptOptions = {},
} = {}) {
  if (!run || !Array.isArray(run.steps)) {
    throw new Error("Valid workflow run with steps array is required");
  }

  let cumulativeSpendWei = 0n;
  const nextSteps = run.steps.map((s) => ({
    ...s,
    settlementStatus: s.settlementStatus || (s.status === "completed" ? "settled" : "unsettled"),
  }));
  let nextAudit = Array.isArray(run.auditEntries) ? [...run.auditEntries] : [];
  const ruleId = run.ruleId || rule?.id || rule?.ruleId || "unknown-rule";

  for (const step of nextSteps) {
    if (step.status === "completed") {
      cumulativeSpendWei += BigInt(String(step.valueWei ?? "0"));
    }
  }

  let nextStatus = "completed";
  let activeIndex = nextSteps.findIndex((s) => s.status !== "completed");
  if (activeIndex === -1) {
    activeIndex = Math.max(0, nextSteps.length - 1);
  }

  for (let i = 0; i < nextSteps.length; i++) {
    const step = nextSteps[i];
    if (step.status === "completed") {
      continue;
    }

    activeIndex = i;
    const marketUpdatedAtMs =
      market?.updatedAtMs != null
        ? Number(market.updatedAtMs)
        : market?.timestampMs != null
          ? Number(market.timestampMs)
          : null;
    if (
      marketUpdatedAtMs !== null &&
      Number.isFinite(marketUpdatedAtMs) &&
      Number.isFinite(Number(maxMarketAgeMs)) &&
      Number(maxMarketAgeMs) >= 0 &&
      nowMs - marketUpdatedAtMs > Number(maxMarketAgeMs)
    ) {
      step.status = "blocked";
      step.error = `market_data_stale_age_${nowMs - marketUpdatedAtMs}ms_gt_${Number(maxMarketAgeMs)}ms`;
      nextStatus = "paused_on_guard";
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "workflow_step_blocked",
          stage: "market_staleness",
          allowed: false,
          reason: step.error,
          ruleId,
          chainId: step.chainId,
          metadata: { runId: run.runId, stepIndex: i, kind: step.kind },
          nowMs,
        })
      );
      break;
    }

    const guard = evaluateExecutionPolicy({
      rule,
      session,
      call: {
        to: step.to,
        valueWei: step.valueWei,
        data: step.data,
        chainId: step.chainId,
        expectedOutWei: step.expectedOutWei,
        amountOutMinimumWei: step.amountOutMinimumWei,
        maxSlippageBps: step.maxSlippageBps,
      },
      market,
      nowMs,
      cumulativeSpendWei,
      expectedOutWei: step.expectedOutWei,
      amountOutMinimumWei: step.amountOutMinimumWei,
      maxSlippageBps: step.maxSlippageBps,
    });

    if (!guard.allowed) {
      step.status = "blocked";
      step.error = guard.reason;
      nextStatus = "paused_on_guard";
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "workflow_step_blocked",
          stage: guard.stage || "policy",
          allowed: false,
          reason: guard.reason,
          ruleId,
          chainId: step.chainId,
          metadata: { runId: run.runId, stepIndex: i, kind: step.kind },
          nowMs,
        })
      );
      break;
    }

    step.error = null;
    const effectiveMaxGasGwei = step.maxGasGwei ?? maxGasGwei;
    if (enforceFeeCeiling && effectiveMaxGasGwei !== null && effectiveMaxGasGwei !== undefined) {
      const feeCheck = await enforceJsonRpcFeeCeiling(rpcRequestFn, {
        chainId: step.chainId,
        maxGasGwei: effectiveMaxGasGwei,
      });
      if (!feeCheck.ok || !feeCheck.withinCeiling) {
        step.status = "blocked";
        step.error = feeCheck.reason || "gas_ceiling_exceeded";
        nextStatus = "paused_on_guard";
        nextAudit = appendAuditEntry(
          nextAudit,
          createAuditEntry({
            eventType: "workflow_step_blocked",
            stage: "fee_ceiling",
            allowed: false,
            reason: step.error,
            ruleId,
            chainId: step.chainId,
            metadata: {
              runId: run.runId,
              stepIndex: i,
              kind: step.kind,
              gasGwei: feeCheck.gasGwei,
              maxGasGwei: feeCheck.maxGasGwei,
            },
            nowMs,
          })
        );
        break;
      }
    }

    if (simulateOnRpc && typeof rpcRequestFn === "function") {
      const sim = await simulateJsonRpcCall(rpcRequestFn, {
        from: session?.account ?? null,
        to: step.to,
        data: step.data || "0x",
        valueWei: step.valueWei,
        chainId: step.chainId,
      });
      if (!sim.ok || sim.reverted) {
        step.status = "blocked";
        step.error = sim.revertReason || sim.reason || "rpc_eth_call_reverted";
        nextStatus = "paused_on_guard";
        nextAudit = appendAuditEntry(
          nextAudit,
          createAuditEntry({
            eventType: "workflow_step_blocked",
            stage: "rpc_simulation",
            allowed: false,
            reason: step.error,
            ruleId,
            chainId: step.chainId,
            metadata: { runId: run.runId, stepIndex: i, kind: step.kind },
            nowMs,
          })
        );
        break;
      }
    }

    if (typeof dispatchStepFn === "function") {
      try {
        const res = await dispatchStepFn(step, i, nextSteps);
        const txRef = res?.txRef ?? `0xwf_${i}_${nowMs}`;
        const isCrossChain = step.destinationChainId && step.destinationChainId !== step.chainId;
        step.status = "completed";
        step.txRef = txRef;
        step.sourceTxHash = res?.sourceTxHash ?? txRef;
        step.destTxHash = res?.destTxHash ?? (isCrossChain ? null : txRef);
        step.settlementStatus = res?.settlementStatus ?? (isCrossChain && !res?.destTxHash ? "in_flight" : "settled");
        step.settledAtMs = step.settlementStatus === "settled" ? nowMs : null;
        if (pollReceipt && typeof rpcRequestFn === "function" && txRef) {
          const receiptOutcome = await pollJsonRpcReceipt(rpcRequestFn, txRef, {
            chainId: step.chainId,
            ...pollReceiptOptions,
          });
          if (!receiptOutcome.settled || receiptOutcome.status === "reverted") {
            step.status = "failed";
            step.settlementStatus = receiptOutcome.status === "reverted" ? "reverted" : "unsettled";
            step.error = receiptOutcome.reason || "receipt_not_settled";
            nextStatus = "degraded_partial";
            nextAudit = appendAuditEntry(
              nextAudit,
              createAuditEntry({
                eventType: "workflow_step_failed",
                stage: "receipt_polling",
                allowed: false,
                reason: step.error,
                ruleId,
                chainId: step.chainId,
                txRef,
                metadata: { runId: run.runId, stepIndex: i, attempts: receiptOutcome.attempts },
                nowMs,
              })
            );
            break;
          }
          step.settlementStatus = "settled";
          step.settledAtMs = nowMs;
        }
        cumulativeSpendWei += BigInt(String(step.valueWei ?? "0"));
        nextAudit = appendAuditEntry(
          nextAudit,
          createAuditEntry({
            eventType: "workflow_step_completed",
            stage: "dispatch",
            allowed: true,
            reason: `Completed ${step.kind} on chain ${step.chainId}`,
            ruleId,
            chainId: step.chainId,
            txRef,
            metadata: { runId: run.runId, stepIndex: i, settlementStatus: step.settlementStatus },
            nowMs,
          })
        );
      } catch (err) {
        step.status = "failed";
        step.settlementStatus = "failed";
        step.error = err?.message || "step_dispatch_failed";
        nextStatus = "degraded_partial";
        nextAudit = appendAuditEntry(
          nextAudit,
          createAuditEntry({
            eventType: "workflow_step_failed",
            stage: "dispatch",
            allowed: false,
            reason: step.error,
            ruleId,
            chainId: step.chainId,
            metadata: { runId: run.runId, stepIndex: i, kind: step.kind },
            nowMs,
          })
        );
        break;
      }
    } else if (broadcastOnRpc) {
      let signedTxHex = step.signedTxHex || null;
      if (!signedTxHex && typeof signStepFn === "function") {
        const signed = await signStepFn({ run, step, stepIndex: i, nowMs });
        signedTxHex = typeof signed === "string" ? signed : signed?.signedTxHex || signed?.rawTx || null;
      }
      const broadcastRes = await broadcastJsonRpcRawTransaction(rpcRequestFn, signedTxHex, {
        chainId: step.chainId,
        enforceMaxGasGwei: enforceFeeCeiling ? effectiveMaxGasGwei : null,
      });
      dispatchResult = broadcastRes.ok
        ? { ok: true, txRef: broadcastRes.txHash, txHash: broadcastRes.txHash }
        : { ok: false, reason: broadcastRes.reason || "rpc_broadcast_failed" };
    } else {
      const txRef = step.txRef ?? `0xsim_${i}_${nowMs}`;
      step.status = "completed";
      step.txRef = txRef;
      step.sourceTxHash = step.sourceTxHash ?? txRef;
      step.destTxHash = step.destTxHash ?? txRef;
      step.settlementStatus = "settled";
      step.settledAtMs = nowMs;
      cumulativeSpendWei += BigInt(String(step.valueWei ?? "0"));
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "workflow_step_completed",
          stage: "simulated_dispatch",
          allowed: true,
          reason: `Simulated completion for ${step.kind}`,
          ruleId,
          chainId: step.chainId,
          txRef,
          metadata: { runId: run.runId, stepIndex: i, settlementStatus: step.settlementStatus },
          nowMs,
        })
      );
    }
  }

  if (nextStatus === "completed" && nextSteps.some((s) => s.status === "failed")) {
    nextStatus = "degraded_partial";
  } else if (nextStatus === "completed" && nextSteps.some((s) => s.status === "blocked")) {
    nextStatus = "paused_on_guard";
  }

  return {
    ...run,
    status: nextStatus,
    currentStepIndex: activeIndex,
    updatedAt: new Date(nowMs).toISOString(),
    steps: nextSteps,
    auditEntries: nextAudit,
  };
}

export async function simulateStepPreflight({
  step,
  evaluatePreflightFn,
  rpcSimFn,
  maxGasGwei,
  currentGasGwei,
  quote = {},
  nowMs = Date.now(),
}) {
  if (typeof evaluatePreflightFn === "function") {
    const policy = evaluatePreflightFn({
      calls: [
        {
          to: step?.to,
          valueWei: step?.valueWei ?? "0",
          data: step?.data ?? "0x",
        },
      ],
      expectedOutWei: quote?.expectedOutWei,
      amountOutMinimumWei: quote?.amountOutMinimumWei,
      nowMs,
    });
    if (policy && policy.allowed === false) {
      return {
        ok: false,
        stage: policy.stage || "policy",
        reason: policy.reason || "preflight_policy_blocked",
      };
    }
  }

  if (
    maxGasGwei != null &&
    currentGasGwei != null &&
    Number.isFinite(Number(maxGasGwei)) &&
    Number(currentGasGwei) > Number(maxGasGwei)
  ) {
    return {
      ok: false,
      stage: "simulation_gas",
      reason: `gas_${Number(currentGasGwei)}_exceeds_max_${Number(maxGasGwei)}`,
    };
  }

  if (typeof rpcSimFn === "function") {
    const sim = await rpcSimFn(step);
    if (!sim || sim.reverted) {
      return {
        ok: false,
        stage: "simulation_revert",
        reason: sim?.revertReason || "step_simulation_reverted",
      };
    }
  }

  return { ok: true, stage: "ready", reason: "simulation_passed" };
}

export async function unwindWorkflowRun(run, { executeCompensationFn, nowMs = Date.now() } = {}) {
  if (!run || !Array.isArray(run.steps)) {
    throw new Error("Invalid workflow run for unwind");
  }

  const completedSteps = run.steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step?.status === "completed")
    .reverse();

  const auditLog = Array.isArray(run.auditLog) ? [...run.auditLog] : [];
  let nextAuditEntries = Array.isArray(run.auditEntries) ? [...run.auditEntries] : [];
  const nextSteps = run.steps.map((step) => ({ ...step }));
  const ruleId = run.ruleId || "unknown-rule";

  for (const { step, index } of completedSteps) {
    const compStep = step.compensationStep || {
      kind: step.kind === "SWAP" ? "UNWIND_SWAP" : "REVOKE_APPROVAL",
      chainId: step.destinationChainId || step.chainId,
      to: step.to,
      valueWei: "0",
      data: step.compensationData || "0x",
      idempotencyKey: `${run.runId || "run"}:compensate:${index}`,
    };

    if (typeof executeCompensationFn === "function") {
      const res = await executeCompensationFn(compStep, step, index);
      if (res && res.ok === false) {
        const reason = res.reason || "compensation_failed";
        auditLog.push({
          atMs: nowMs,
          type: "unwind_step_failed",
          stepIndex: index,
          reason,
        });
        nextAuditEntries = appendAuditEntry(
          nextAuditEntries,
          createAuditEntry({
            eventType: "workflow_unwind_partial_recovery",
            stage: "unwind",
            allowed: false,
            reason,
            ruleId,
            chainId: compStep.chainId,
            metadata: { runId: run.runId, stepIndex: index, idempotencyKey: compStep.idempotencyKey },
            nowMs,
          })
        );
        return {
          ...run,
          steps: nextSteps,
          status: "awaiting_recovery",
          recoveryReason: reason,
          updatedAtMs: nowMs,
          auditLog,
          auditEntries: nextAuditEntries,
        };
      }
    }

    nextSteps[index] = {
      ...nextSteps[index],
      status: "compensated",
      settlementStatus: "compensated",
      compensatedAtMs: nowMs,
      compensationIdempotencyKey: compStep.idempotencyKey,
    };

    auditLog.push({
      atMs: nowMs,
      type: "step_compensated",
      stepIndex: index,
      idempotencyKey: compStep.idempotencyKey,
    });
    nextAuditEntries = appendAuditEntry(
      nextAuditEntries,
      createAuditEntry({
        eventType: "workflow_unwind_step_compensated",
        stage: "unwind",
        allowed: true,
        reason: `Compensated step ${index} (${step.kind})`,
        ruleId,
        chainId: compStep.chainId,
        metadata: { runId: run.runId, stepIndex: index, idempotencyKey: compStep.idempotencyKey },
        nowMs,
      })
    );
  }

  return {
    ...run,
    steps: nextSteps,
    status: "rolled_back",
    updatedAtMs: nowMs,
    auditLog,
    auditEntries: nextAuditEntries,
  };
}

export async function retryUnwindRun({
  run,
  compensateStepFn = null,
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  if (!run || typeof run !== "object") {
    throw new Error("Valid workflow run object is required for retryUnwindRun");
  }

  const nextRun = {
    ...run,
    steps: Array.isArray(run.steps) ? run.steps.map((s) => ({ ...s })) : [],
    compensatedKeys: Array.isArray(run.compensatedKeys) ? [...run.compensatedKeys] : [],
    compensationErrors: Array.isArray(run.compensationErrors) ? [...run.compensationErrors] : [],
    updatedAtMs: Number(nowMs),
  };

  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const compensatedSet = new Set(nextRun.compensatedKeys);
  const ruleId = nextRun.ruleId || "workflow-rule";

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: "workflow_unwind_retry_started",
      stage: "saga_recovery",
      allowed: true,
      reason: `Retrying unwind for run ${nextRun.runId} from status ${nextRun.status}`,
      ruleId,
      chainId: nextRun.chainId ?? 0,
      metadata: {
        runId: nextRun.runId,
        priorStatus: nextRun.status,
        alreadyCompensated: compensatedSet.size,
      },
      nowMs,
    })
  );

  let remainingFailure = false;
  const nextErrors = [];

  for (let i = nextRun.steps.length - 1; i >= 0; i--) {
    const step = nextRun.steps[i];
    const needsCompensation =
      step?.status === "completed" ||
      step?.status === "compensated" ||
      step?.status === "compensation_failed" ||
      Boolean(step?.txRef);

    if (!needsCompensation) continue;

    const idemKey = `${nextRun.runId}:compensate:${i}`;
    if (compensatedSet.has(idemKey) || step.status === "compensated") {
      compensatedSet.add(idemKey);
      step.status = "compensated";
      step.compensationError = null;
      continue;
    }

    if (typeof compensateStepFn !== "function") {
      remainingFailure = true;
      const errMsg = "missing_compensate_step_fn";
      step.status = "compensation_failed";
      step.compensationError = errMsg;
      nextErrors.push({ stepIndex: i, idempotencyKey: idemKey, reason: errMsg });
      continue;
    }

    try {
      const compResult = await compensateStepFn({
        run: nextRun,
        step,
        stepIndex: i,
        idempotencyKey: idemKey,
        nowMs,
      });
      const ok = compResult === undefined || compResult === null || Boolean(compResult?.ok ?? true);
      if (!ok) {
        throw new Error(compResult?.reason || compResult?.error || "compensation_step_rejected");
      }
      compensatedSet.add(idemKey);
      step.status = "compensated";
      step.compensatedAtMs = Number(nowMs);
      step.compensationTxRef = compResult?.txRef ?? step.compensationTxRef ?? null;
      step.compensationError = null;
    } catch (err) {
      remainingFailure = true;
      const errMsg = err?.shortMessage || err?.reason || err?.message || "compensation_retry_failed";
      step.status = "compensation_failed";
      step.compensationError = errMsg;
      nextErrors.push({ stepIndex: i, idempotencyKey: idemKey, reason: errMsg });
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "workflow_unwind_retry_step_failed",
          stage: "saga_recovery",
          allowed: false,
          reason: errMsg,
          ruleId,
          chainId: step.chainId ?? nextRun.chainId ?? 0,
          metadata: { runId: nextRun.runId, stepIndex: i, idempotencyKey: idemKey },
          nowMs,
        })
      );
    }
  }

  nextRun.compensatedKeys = Array.from(compensatedSet);
  nextRun.compensationErrors = nextErrors;
  nextRun.status = remainingFailure ? "awaiting_recovery" : "rolled_back";

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: remainingFailure ? "workflow_unwind_awaiting_recovery" : "workflow_unwind_recovered",
      stage: "saga_recovery",
      allowed: !remainingFailure,
      reason: remainingFailure
        ? `Unwind retry left ${nextErrors.length} step(s) in awaiting_recovery`
        : `All required legs compensated; run ${nextRun.runId} rolled_back`,
      ruleId,
      chainId: nextRun.chainId ?? 0,
      metadata: {
        runId: nextRun.runId,
        status: nextRun.status,
        compensatedCount: nextRun.compensatedKeys.length,
        errorCount: nextErrors.length,
      },
      nowMs,
    })
  );

  return {
    run: nextRun,
    recovered: !remainingFailure,
    status: nextRun.status,
    auditEntries: nextAudit,
  };
}
