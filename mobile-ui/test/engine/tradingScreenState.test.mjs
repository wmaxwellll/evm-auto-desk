import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTradingScreenModel,
  bindTradingScreenView,
} from "../../src/ui/tradingScreenState.js";
import { createCrossChainWorkflowEngine } from "../../src/session/crossChainWorkflowEngine.js";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";

test("buildTradingScreenModel formats workflowRuns, flags active/attention counts, and builds retroView", () => {
  const model = buildTradingScreenModel(
    {
      workflowRuns: [
        {
          runId: "wf-1",
          status: "IN_FLIGHT_BRIDGE",
          activeLegIndex: 1,
          legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
        },
        {
          runId: "wf-2",
          status: "PAUSED",
          activeLegIndex: 0,
          legs: [{ kind: "SWAP" }],
          reasons: ["GUARDRAILS_PAUSED"],
        },
      ],
    },
    "amberCrt"
  );

  assert.equal(model.workflowItems.length, 2);
  assert.equal(model.activeWorkflowCount, 1);
  assert.equal(model.attentionWorkflowCount, 1);
  assert.equal(model.hasActiveWorkflows, true);
  assert.equal(model.hasWorkflowAttention, true);
  assert.equal(model.retroThemeId, "amberCrt");
  assert.match(model.retroView.headerLine, /AMBER MONOCHROME/);
  assert.match(model.workflowStatusText, /\[BRIDGING\] wf-1/);
  assert.match(model.workflowStatusText, /\[PAUSED \/ APPROVAL\] wf-2/);
});

test("bindTradingScreenView projects facade workflowRuns, updates on ticks, and switches retro themes", async () => {
  const engine = createCrossChainWorkflowEngine({
    nowFn: () => 8_000,
    executeLeg: async ({ leg, amountIn }) => ({
      ok: true,
      txHash: `0x_${leg.kind.toLowerCase()}`,
      inFlightBridge: leg.kind === "BRIDGE",
      amountOut: amountIn,
    }),
    pollBridge: async ({ leg }) => ({
      settled: true,
      destinationTxHash: "0xdest_ui_test",
      amountOut: leg.amountIn ?? leg.amountInWei ?? "2500",
    }),
  });

  const facade = createSeamlessTradingFacade({
    workflowEngine: engine,
    nowFn: () => 8_000,
  });

  const seenStates = [];
  const binding = bindTradingScreenView(
    facade,
    (state) => {
      seenStates.push(state);
    },
    "crtGreen"
  );

  engine.createOrGetRun({
    rule: { id: "ui-screen-wf", amountInWei: "2500" },
    triggerWindowId: "tw-ui-screen",
  });

  await facade.runWorkflowTickCycle();

  const screenState = binding.getScreenState();
  assert.equal(screenState.workflowItems.length, 1);
  assert.equal(screenState.retroThemeId, "crtGreen");
  assert.ok(
    screenState.workflowStatusText.includes("ui-screen-wf") ||
      screenState.workflowItems[0].runId.length > 0
  );

  const switched = binding.setRetroTheme("vga91");
  assert.equal(switched.retroThemeId, "vga91");
  assert.match(switched.retroView.headerLine, /EARLY 90S VGA DESK/);
  assert.ok(seenStates.length >= 2);

  binding.unsubscribe();
});
