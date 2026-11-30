import test from "node:test";
import assert from "node:assert/strict";
import {
  RETRO_PALETTES,
  RETRO_TYPOGRAPHY,
  getRetroPalette,
  buildRetroScreenView,
} from "../../src/ui/retroTheme.js";

test("getRetroPalette returns requested late-80s/early-90s theme and falls back to crtGreen", () => {
  assert.equal(getRetroPalette("amberCrt").id, "amberCrt");
  assert.equal(getRetroPalette("vga91").id, "vga91");
  assert.equal(getRetroPalette("nonexistent").id, RETRO_PALETTES.crtGreen.id);
  assert.equal(RETRO_TYPOGRAPHY.borderRadiusPx, 0);
  assert.equal(RETRO_TYPOGRAPHY.shadow, "none");
});

test("buildRetroScreenView renders terminal lines with palette and typography tokens", () => {
  const view = buildRetroScreenView(
    {
      activeWorkflowCount: 1,
      attentionWorkflowCount: 1,
      workflowRuns: [
        {
          runId: "wf-retro-1",
          status: "IN_FLIGHT_BRIDGE",
          activeLegIndex: 1,
          legs: [{ kind: "SWAP" }, { kind: "BRIDGE" }],
          lastTxHash: "0xdeadbeef1234",
        },
      ],
    },
    "crtGreen"
  );

  assert.equal(view.themeId, "crtGreen");
  assert.match(view.headerLine, /P1 PHOSPHOR GREEN/);
  assert.match(view.terminalText, /\*> \[BRIDGING\] wf-retro-1/);
  assert.match(view.terminalText, /\[0xdeadbeef\]/);
});
