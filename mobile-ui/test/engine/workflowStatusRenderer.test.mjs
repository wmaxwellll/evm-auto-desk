import test from "node:test";
import assert from "node:assert/strict";
import {
  formatWorkflowRunSummary,
  formatWorkflowRunsForUi,
  renderWorkflowStatusText,
} from "../../src/ui/workflowStatusRenderer.js";
import { createCrossChainWorkflowEngine } from "../../src/session/crossChainWorkflowEngine.js";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";

test("formatWorkflowRunSummary and renderWorkflowStatusText format bridge, paused, and completed states", () => {
  const rows = formatWorkflowRunsForUi([
    {
      runId: "wf-bridge-1",
      status: "IN_FLIGHT_BRIDGE",
      activeLegIndex: 1,
      legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }, { kind: "SUPPLY" }],
      lastTxHash: "0x1234567890abcdef",
    },
    {
      runId: "wf-paused-2",
      status: "PAUSED",
      activeLegIndex: 0,
      legs: [{ kind: "SWAP" }],
      reasons: ["SESSION_SCOPE_MISMATCH"],
    },
  ]);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].badge, "BRIDGING");
  assert.equal(rows[0].isActive, true);
  assert.match(rows[0].detail, /Leg 2\/3 \(BRIDGE\)/);
  assert.match(rows[0].detail, /Awaiting bridge settlement/);

  assert.equal(rows[1].badge, "PAUSED / APPROVAL");
  assert.equal(rows[1].needsAttention, true);
  assert.match(rows[1].detail, /SESSION_SCOPE_MISMATCH/);

  const text = renderWorkflowStatusText(rows);
  assert.match(text, /\[BRIDGING\] wf-bridge-1/);
  assert.match(text, /\[PAUSED \/ APPROVAL\] wf-paused-2/);

  const emptySummary = formatWorkflowRunSummary(null);
  assert.equal(emptySummary.status, "UNKNOWN");
});

test("facade viewState workflowRuns renders cleanly through workflowStatusRenderer", () => {
  const engine = createCrossChainWorkflowEngine({
    nowFn: () => 4_000,
    executeLeg: async ({ leg, amountIn }) => ({
      ok: true,
      txHash: "0xabc123456789",
      amountOut: amountIn,
    }),
  });

  const facade = createSeamlessTradingFacade({
    workflowEngine: engine,
    nowFn: () => 4_000,
  });

  engine.createOrGetRun({
    rule: { id: "ui-wf-1", amountInWei: "500" },
    triggerWindowId: "tw-ui-1",
  });

  const viewState = facade.getViewState();
  const formatted = formatWorkflowRunsForUi(viewState.workflowRuns);
  assert.equal(formatted.length, 1);
  assert.ok(formatted[0].runId.length > 0);
});
