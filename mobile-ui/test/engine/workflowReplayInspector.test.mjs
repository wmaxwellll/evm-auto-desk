import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkflowReplayInspector,
  verifyHashChain,
  checkStateInvariants,
  simulateCounterfactualReplay,
  compareReplayHistories,
  renderDivergenceReport,
} from "../../src/ui/workflowReplayInspector.js";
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
  assert.ok(f2.frameHash);
  assert.equal(f2.prevHash, f1.frameHash);
  assert.ok(f2.deltas.length >= 1);

  const integrity = inspector.inspectIntegrity();
  assert.equal(integrity.ok, true);
  assert.equal(integrity.chain.checkedCount, 2);
  assert.equal(integrity.invariants.ok, true);

  const steppedBack = inspector.stepReplay(2, -1);
  assert.equal(steppedBack.tickIndex, 1);

  inspector.setReplayTheme("amberCrt");
  assert.equal(inspector.verifyChain().ok, true);

  const dump = inspector.renderInspectorDump(2);
  assert.match(dump, /FLIGHT RECORDER \/\/ TICK #2\/2/);
  assert.match(dump, /CHAIN:OK \| INVARIANTS:OK/);
  assert.match(dump, /AMBER MONOCHROME/);
});

test("verifyHashChain detects tampered frames and checkStateInvariants catches regressions", () => {
  const inspector = createWorkflowReplayInspector({ themeId: "crtGreen" });

  inspector.recordTick({
    workflowRuns: [
      {
        runId: "wf-inv-1",
        status: "SETTLED",
        activeLegIndex: 1,
        legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
      },
    ],
  });

  inspector.recordTick({
    workflowRuns: [
      {
        runId: "wf-inv-1",
        status: "RUNNING",
        activeLegIndex: 0,
        legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
      },
    ],
  });

  const inv = checkStateInvariants(inspector.getHistory());
  assert.equal(inv.ok, false);
  assert.equal(inv.violations[0].code, "TERMINAL_TO_ACTIVE_REGRESSION");

  const tampered = inspector.getHistory().map((f, idx) =>
    idx === 0
      ? {
          ...f,
          deltas: ["+wf-inv-1 [TAMPERED] LEG 1"],
        }
      : f
  );
  const chainCheck = verifyHashChain(tampered);
  assert.equal(chainCheck.ok, false);
  assert.equal(chainCheck.brokenAtTick, 1);
  assert.equal(chainCheck.reason, "FRAME_HASH_MISMATCH");
});

test("simulateCounterfactualReplay enforces bridge stall policy and reports first divergence tick", () => {
  const baseline = createWorkflowReplayInspector({ themeId: "crtGreen" });

  baseline.recordTick(
    {
      workflowRuns: [
        {
          runId: "wf-cf-1",
          status: "IN_FLIGHT_BRIDGE",
          activeLegIndex: 1,
          legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
        },
      ],
    },
    { recordedAt: 100, source: "t1" }
  );

  baseline.recordTick(
    {
      workflowRuns: [
        {
          runId: "wf-cf-1",
          status: "IN_FLIGHT_BRIDGE",
          activeLegIndex: 1,
          legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
        },
      ],
    },
    { recordedAt: 200, source: "t2" }
  );

  const sim = simulateCounterfactualReplay(
    baseline.getHistory(),
    { pauseBridgeStallTicks: 1, overrideStatus: "PAUSED_GUARDRAIL" },
    { themeId: "vga91" }
  );

  assert.equal(sim.integrity.ok, true);
  assert.equal(sim.interventions.length, 1);
  assert.equal(sim.interventions[0].tickIndex, 2);
  assert.equal(sim.divergence.identical, false);
  assert.equal(sim.divergence.firstDivergenceTick, 2);

  const report = renderDivergenceReport(sim.divergence);
  assert.match(report, /FIRST TICK #2/);
  assert.match(report, /wf-cf-1:IN_FLIGHT_BRIDGE->PAUSED_GUARDRAIL/);

  const identical = compareReplayHistories(baseline.getHistory(), baseline.getHistory());
  assert.equal(identical.identical, true);
  assert.equal(identical.firstDivergenceTick, null);
  assert.match(renderDivergenceReport(identical), /IDENTICAL \(2 TICKS\)/);
});
