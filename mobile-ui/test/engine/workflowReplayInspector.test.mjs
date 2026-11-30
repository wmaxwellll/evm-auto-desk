import test from "node:test";
import assert from "node:assert/strict";
import { createWorkflowReplayInspector } from "../../src/ui/workflowReplayInspector.js";
import { createCrossChainWorkflowEngine } from "../../src/session/crossChainWorkflowEngine.js";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";

test("createWorkflowReplayInspector records tick snapshots, computes diffs, and scrubs ticks", async () => {
  let clock = 1000;
  const engine = createCrossChainWorkflowEngine({
    nowFn: () => clock,
    executeLeg: async ({ leg, amountIn }) => ({
      ok: true,
      txHash: `0x_${leg.kind.toLowerCase()}_hash`,
      inFlightBridge: leg.kind === "BRIDGE",
      amountOut: amountIn,
    }),
    pollBridge: async ({ leg }) => ({
      settled: true,
      destinationTxHash: "0x_settled_dest",
      amountOut: leg.amountIn ?? leg.amountInWei ?? "1000",
    }),
  });

  const facade = createSeamlessTradingFacade({
    workflowEngine: engine,
    nowFn: () => clock,
  });

  const inspector = createWorkflowReplayInspector({ themeId: "crtGreen" });

  engine.createOrGetRun({
    rule: { id: "replay-wf-1", amountInWei: "1000" },
    triggerWindowId: "tw-replay-1",
  });

  const f1 = inspector.recordTick(facade.getViewState(), { recordedAt: clock, source: "initial" });
  clock += 500;
  await facade.runWorkflowTickCycle();
  const f2 = inspector.recordTick(facade.getViewState(), { recordedAt: clock, source: "tick-1" });

  assert.equal(inspector.getHistory().length, 2);
  assert.equal(f1.tickIndex, 1);
  assert.equal(f2.tickIndex, 2);
  assert.ok(f2.deltas.length >= 1);

  const steppedBack = inspector.stepReplay(2, -1);
  assert.equal(steppedBack.tickIndex, 1);

  inspector.setReplayTheme("amberCrt");
  const dump = inspector.renderInspectorDump(2);
  assert.match(dump, /FLIGHT RECORDER \/\/ TICK #2\/2/);
  assert.match(dump, /AMBER MONOCHROME/);
});
