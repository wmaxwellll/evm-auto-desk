import test from "node:test";
import assert from "node:assert/strict";
import {
  createCrossChainWorkflowEngine,
  WORKFLOW_STATUS,
  LEG_STATUS,
} from "../../src/session/crossChainWorkflowEngine.js";
import { createCrossChainWorkflowRunner } from "../../src/session/crossChainWorkflowRunner.js";
import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";

test("multi-leg workflow pauses on out-of-scope bridge leg and resumes cleanly after fallback approval", async () => {
  let nowMs = 1_000;
  let bridgeInScope = false;
  const swapCalls = [];
  const bridgeCalls = [];
  const supplyCalls = [];
  const fallbackQueue = createInteractiveFallbackQueue();

  const engine = createCrossChainWorkflowEngine({
    fallbackQueue,
    nowFn: () => nowMs,
    executeLeg: async ({ leg, amountIn }) => {
      if (leg.kind === "SWAP") {
        swapCalls.push(amountIn);
        return {
          ok: true,
          txHash: "0x" + "11".repeat(32),
          amountOut: String(BigInt(amountIn) - 20n),
        };
      }
      if (leg.kind === "BRIDGE") {
        bridgeCalls.push(amountIn);
        if (!bridgeInScope) {
          return {
            ok: false,
            outOfScope: true,
            reasons: ["OUT_OF_SESSION_SCOPE"],
          };
        }
        return {
          ok: true,
          txHash: "0x" + "22".repeat(32),
          inFlightBridge: true,
          amountOut: amountIn,
        };
      }
      supplyCalls.push(amountIn);
      return {
        ok: true,
        txHash: "0x" + "33".repeat(32),
        amountOut: amountIn,
      };
    },
    pollBridge: async ({ leg }) => ({
      settled: true,
      destinationTxHash: "0x" + "44".repeat(32),
      amountOut: leg.amountIn,
    }),
  });

  const runner = createCrossChainWorkflowRunner({
    workflowEngine: engine,
    nowFn: () => nowMs,
  });

  const run = engine.createOrGetRun({
    rule: { id: "dip-to-aave", amountInWei: "1000" },
    triggerWindowId: "win-100",
  });

  // 1. SWAP executes (1000 -> 980), then BRIDGE is blocked as out-of-scope
  const pausedResult = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(pausedResult.snapshot.status, WORKFLOW_STATUS.AWAITING_APPROVAL);
  assert.equal(pausedResult.snapshot.legs[0].status, LEG_STATUS.CONFIRMED);
  assert.equal(pausedResult.snapshot.legs[0].amountOut, "980");
  assert.equal(pausedResult.snapshot.legs[1].status, LEG_STATUS.FALLBACK_QUEUED);
  assert.equal(pausedResult.snapshot.legs[2].amountIn, null);
  assert.deepEqual(swapCalls, ["1000"]);

  const pending = fallbackQueue.listPending();
  assert.equal(pending.length, 1);
  const queuedItem = pending[0];
  const legKey = queuedItem.idempotencyKey || queuedItem.id;

  // 2. Approve fallback item and resolve the queued bridge leg
  bridgeInScope = true;
  nowMs = 2_000;
  await fallbackQueue.approve(queuedItem.id, async () => ({ approved: true }));

  const resolved = await engine.resolveFallbackForLeg(legKey, {
    approved: true,
    executionResult: {
      txHash: "0x" + "22".repeat(32),
      inFlightBridge: true,
      amountOut: "980",
    },
  });
  assert.equal(resolved.ok, true);

  // 3. Advance workflow through bridge settlement and Aave supply to COMPLETED
  const completedResult = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(completedResult.ok, true);
  assert.equal(completedResult.snapshot.status, WORKFLOW_STATUS.COMPLETED);
  assert.equal(completedResult.snapshot.legs[1].status, LEG_STATUS.CONFIRMED);
  assert.equal(completedResult.snapshot.legs[2].status, LEG_STATUS.CONFIRMED);
  assert.equal(completedResult.snapshot.legs[2].amountIn, "980");
  assert.equal(swapCalls.length, 1);
  assert.deepEqual(supplyCalls, ["980"]);
});
