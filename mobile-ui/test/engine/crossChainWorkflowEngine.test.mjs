import test from "node:test";
import assert from "node:assert/strict";
import {
  createCrossChainWorkflowEngine,
  WORKFLOW_STATUS,
  LEG_STATUS,
} from "../../src/session/crossChainWorkflowEngine.js";

test("completes 3-leg Base swap -> Base-to-Arbitrum bridge -> Arbitrum Aave supply with amountOut handoff", async () => {
  let now = 10_000;
  const receipts = [];
  const engine = createCrossChainWorkflowEngine({
    nowFn: () => now,
    receiptLedger: { record: (r) => receipts.push(r) },
    executeLeg: async ({ leg, amountIn }) => {
      if (leg.kind === "SWAP") {
        return { ok: true, txHash: "0xswap1", amountOut: String(BigInt(amountIn) - 10n) };
      }
      if (leg.kind === "BRIDGE") {
        return { ok: true, txHash: "0xbridge1", inFlightBridge: true };
      }
      if (leg.kind === "AAVE_SUPPLY") {
        return { ok: true, txHash: "0xaave1", amountOut: amountIn };
      }
      return { ok: false };
    },
    pollBridge: async ({ leg }) => {
      if (now < 12_000) return { settled: false };
      return { settled: true, destinationTxHash: "0xdest1", amountOut: leg.amountIn };
    },
  });

  const created = engine.createOrGetRun({
    rule: { id: "eth-dip-cbeth-aave", amountInWei: "1000" },
    triggerWindowId: "win-1",
  });
  assert.equal(created.runId, "eth-dip-cbeth-aave:win-1");

  await engine.advanceRun(created.runId);
  let snap = engine.getRun(created.runId);
  assert.equal(snap.legs[0].status, LEG_STATUS.CONFIRMED);
  assert.equal(snap.legs[0].amountOut, "990");
  assert.equal(snap.activeLegIndex, 1);
  assert.equal(snap.legs[1].amountIn, "990");

  await engine.advanceRun(created.runId);
  snap = engine.getRun(created.runId);
  assert.equal(snap.status, WORKFLOW_STATUS.IN_FLIGHT_BRIDGE);
  assert.equal(snap.legs[1].status, LEG_STATUS.IN_FLIGHT_BRIDGE);

  now = 11_000;
  await engine.advanceRun(created.runId);
  assert.equal(engine.getRun(created.runId).legs[1].status, LEG_STATUS.IN_FLIGHT_BRIDGE);

  now = 12_500;
  await engine.advanceRun(created.runId);
  snap = engine.getRun(created.runId);
  assert.equal(snap.legs[1].status, LEG_STATUS.CONFIRMED);
  assert.equal(snap.activeLegIndex, 2);
  assert.equal(snap.legs[2].amountIn, "990");

  await engine.advanceRun(created.runId);
  snap = engine.getRun(created.runId);
  assert.equal(snap.legs[2].status, LEG_STATUS.CONFIRMED);
  assert.equal(snap.status, WORKFLOW_STATUS.COMPLETED);
  assert.ok(receipts.length >= 4);
});

test("queues out-of-scope leg into fallback queue and resumes downstream leg on approval", async () => {
  const queued = [];
  let forceCapExceeded = true;

  const engine = createCrossChainWorkflowEngine({
    fallbackQueue: { enqueue: (item) => queued.push(item) },
    executeLeg: async ({ leg, amountIn }) => {
      if (leg.kind === "SWAP" && forceCapExceeded) {
        return { ok: false, reasons: ["SPEND_CAP_EXCEEDED"] };
      }
      if (leg.kind === "SWAP") {
        return { ok: true, txHash: "0xswap2", amountOut: "500" };
      }
      if (leg.kind === "BRIDGE") {
        return { ok: true, txHash: "0xbridge2", amountOut: "500" };
      }
      return { ok: true, txHash: "0xaave2", amountOut: "500" };
    },
    pollBridge: async ({ leg }) => ({
      settled: true,
      destinationTxHash: "0xdest2",
      amountOut: leg.amountIn,
    }),
  });

  const run = engine.createOrGetRun({
    rule: { id: "dip-rule", amountInWei: "500" },
    triggerWindowId: "win-2",
  });

  await engine.advanceRun(run.runId);
  assert.equal(engine.getRun(run.runId).status, WORKFLOW_STATUS.AWAITING_APPROVAL);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].idempotencyKey, "dip-rule:win-2:leg1:swap:8453");

  forceCapExceeded = false;
  await engine.resolveFallbackForLeg(queued[0].idempotencyKey, {
    approved: true,
    executionResult: { txHash: "0xapproved-swap", amountOut: "500" },
  });

  await engine.advanceRun(run.runId); // Leg 2: enters IN_FLIGHT_BRIDGE
  await engine.advanceRun(run.runId); // Leg 2: pollBridge settles -> Leg 3
  await engine.advanceRun(run.runId); // Leg 3: AAVE_SUPPLY confirms -> COMPLETED
  assert.equal(engine.getRun(run.runId).status, WORKFLOW_STATUS.COMPLETED);
  assert.equal(engine.getRun(run.runId).legs[2].amountIn, "500");
});
