import test from "node:test";
import assert from "node:assert/strict";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";
import {
  createCrossChainWorkflowEngine,
  WORKFLOW_STATUS,
} from "../../src/session/crossChainWorkflowEngine.js";

test("runWorkflowTickCycle advances active bridge run and records receipt in receiptLedger", async () => {
  let now = 2_000;
  const recorded = [];

  const engine = createCrossChainWorkflowEngine({
    nowFn: () => now,
    executeLeg: async ({ leg, amountIn }) => {
      if (leg.kind === "SWAP") {
        return { ok: true, txHash: "0xswap_tick", amountOut: String(BigInt(amountIn) - 10n) };
      }
      if (leg.kind === "BRIDGE") {
        return { ok: true, txHash: "0xbridge_tick", inFlightBridge: true, amountOut: amountIn };
      }
      return { ok: true, txHash: "0xaave_tick", amountOut: amountIn };
    },
    pollBridge: async ({ leg }) => {
      if (now < 8_000) return { settled: false };
      return {
        settled: true,
        destinationTxHash: "0xdest_tick",
        amountOut: leg.amountIn ?? leg.amountInWei ?? "990",
      };
    },
  });

  const ledger = {
    recordReceipt: async (entry) => {
      recorded.push(entry);
      return entry;
    },
  };

  const facade = createSeamlessTradingFacade({
    workflowEngine: engine,
    receiptLedger: ledger,
    nowFn: () => now,
  });

  const run = engine.createOrGetRun({
    rule: { id: "tick-workflow-1", amountInWei: "1000" },
    triggerWindowId: "tw-1",
  });

  const firstTick = await facade.runWorkflowTickCycle();
  assert.equal(firstTick.processed, 1);
  assert.equal(firstTick.results[0].runId, run.runId);
  assert.equal(firstTick.results[0].result.snapshot.status, WORKFLOW_STATUS.IN_FLIGHT_BRIDGE);
  assert.ok(recorded.length >= 1);
  assert.equal(recorded[0].runId, run.runId);
  assert.equal(recorded[0].status, WORKFLOW_STATUS.IN_FLIGHT_BRIDGE);

  now = 9_000;
  const secondTick = await facade.runWorkflowTickCycle();
  assert.equal(secondTick.processed, 1);
  assert.equal(secondTick.results[0].result.snapshot.status, WORKFLOW_STATUS.COMPLETED);
  assert.ok(recorded.some((r) => r.status === WORKFLOW_STATUS.COMPLETED));
});
