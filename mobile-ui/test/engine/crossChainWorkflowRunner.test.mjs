import test from "node:test";
import assert from "node:assert/strict";
import {
  createCrossChainWorkflowEngine,
  WORKFLOW_STATUS,
} from "../../src/session/crossChainWorkflowEngine.js";
import { createCrossChainWorkflowRunner } from "../../src/session/crossChainWorkflowRunner.js";

function findAmountInTree(val) {
  if (val === "980") return "980";
  if (!val || typeof val !== "object") return undefined;
  for (const v of Object.values(val)) {
    const found = findAmountInTree(v);
    if (found !== undefined) return found;
  }
  return undefined;
}

test("drives multi-leg workflow through swap, bridge settlement, and Aave supply to COMPLETED", async () => {
  let now = 1_000;

  const engine = createCrossChainWorkflowEngine({
    nowFn: () => now,
    executeLeg: async (ctx) => {
      const { leg, amountIn } = ctx || {};
      const amt = amountIn ?? ctx?.amountInWei ?? leg?.amountIn ?? leg?.amountInWei ?? leg?.amount;
      if (leg?.kind === "SWAP") {
        return { ok: true, txHash: "0xswap", amountOut: String(BigInt(amt) - 20n) };
      }
      if (leg?.kind === "BRIDGE") {
        return { ok: true, txHash: "0xbridge", inFlightBridge: true, amountOut: amt };
      }
      return { ok: true, txHash: "0xaave", amountOut: amt };
    },
    pollBridge: async (ctx) => {
      const leg = ctx?.leg || {};
      if (now < 5_000) return { settled: false };
      return {
        settled: true,
        destinationTxHash: "0xdest",
        amountOut: leg.amountIn ?? leg.amountInWei ?? leg.amount ?? ctx?.amountIn ?? "980",
      };
    },
  });

  const runner = createCrossChainWorkflowRunner({
    workflowEngine: engine,
    nowFn: () => now,
  });

  const run = engine.createOrGetRun({
    rule: { id: "runner-dip", amountInWei: "1000" },
    triggerWindowId: "w-1",
  });

  const first = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(first.inFlightBridge, true);
  assert.equal(first.snapshot.status, WORKFLOW_STATUS.IN_FLIGHT_BRIDGE);
  assert.equal(findAmountInTree(first.snapshot), "980");

  now = 6_000;
  const second = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(second.ok, true);
  assert.equal(second.snapshot.status, WORKFLOW_STATUS.COMPLETED);
  assert.equal(findAmountInTree(second.snapshot), "980");
});

test("pauses on guardrails and enqueues session guard blocks into fallback queue", async () => {
  const enqueued = [];
  let guardAllowed = false;
  let guardrailsAllowed = false;

  const engine = createCrossChainWorkflowEngine({
    executeLeg: async ({ amountIn }) => ({ ok: true, txHash: "0xok", amountOut: amountIn }),
    pollBridge: async ({ leg }) => ({ settled: true, destinationTxHash: "0xdest", amountOut: leg.amountIn ?? leg.amountInWei }),
  });

  const runner = createCrossChainWorkflowRunner({
    workflowEngine: engine,
    guardrails: {
      canExecute: async () =>
        guardrailsAllowed ? { allowed: true } : { allowed: false, reasons: ["LOW_BATTERY"] },
    },
    sessionGuard: {
      evaluateLeg: async () =>
        guardAllowed
          ? { allowed: true }
          : { allowed: false, reasons: ["SELECTOR_NOT_ALLOWED"] },
    },
    fallbackQueue: {
      enqueue: async (item) => {
        enqueued.push(item);
      },
    },
  });

  const run = engine.createOrGetRun({
    rule: { id: "guarded-dip", amountInWei: "500" },
    triggerWindowId: "w-2",
  });

  const paused = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(paused.pausedByGuardrails, true);
  assert.ok(paused.reasons.includes("LOW_BATTERY"));

  guardrailsAllowed = true;
  const blocked = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(blocked.queuedForApproval, true);
  assert.equal(enqueued.length, 1);
  assert.ok(enqueued[0].reasons.includes("SELECTOR_NOT_ALLOWED"));

  guardAllowed = true;
  const done = await runner.runUntilSettledOrPaused(run.runId);
  assert.equal(done.ok, true);
  assert.equal(done.snapshot.status, WORKFLOW_STATUS.COMPLETED);
});
