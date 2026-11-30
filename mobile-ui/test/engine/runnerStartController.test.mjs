import test from "node:test";
import assert from "node:assert/strict";

import { createRunnerStartController } from "../../src/session/runnerStartController.js";

test("createRunnerStartController sends start and pause commands and syncs bridge snapshot", async () => {
  const sentCommands = [];
  let runnerMode = "paused";

  const mockBridge = {
    getStatus: async () => ({
      status: "LIVE",
      connected: true,
      runnerState: runnerMode,
      source: "http",
      ageMs: 250,
      checkedAtMs: 50_000,
    }),
    sendCommand: async (command, payload) => {
      sentCommands.push({ command, payload });
      runnerMode = command === "start" ? "running" : "paused";
      return { ok: true, command, data: { accepted: true } };
    },
  };

  const ctrl = createRunnerStartController({ bridgeClient: mockBridge });

  const started = await ctrl.setRunning(true, { source: "mobile_ui_start" });
  assert.equal(started.desiredMode, "ACTIVE");
  assert.equal(started.runnerState, "running");
  assert.equal(started.badgeLabel, "Termux Live");
  assert.equal(started.lastCommandOk, true);
  assert.equal(sentCommands.length, 1);
  assert.equal(sentCommands[0].command, "start");

  const paused = await ctrl.setRunning(false, { source: "mobile_ui_pause" });
  assert.equal(paused.desiredMode, "PAUSED");
  assert.equal(paused.runnerState, "paused");
  assert.equal(paused.badgeLabel, "Termux Paused");
  assert.equal(sentCommands.length, 2);
  assert.equal(sentCommands[1].command, "pause");
});

test("createRunnerStartController records failure cleanly when Termux bridge is offline", async () => {
  const mockBridge = {
    getStatus: async () => ({
      status: "OFFLINE",
      connected: false,
      runnerState: "unknown",
      source: "none",
      ageMs: null,
      checkedAtMs: 50_000,
    }),
    sendCommand: async (command) => ({
      ok: false,
      command,
      error: "ECONNREFUSED",
    }),
  };

  const ctrl = createRunnerStartController({ bridgeClient: mockBridge });
  const res = await ctrl.setRunning(true, { source: "mobile_ui_start" });
  assert.equal(res.desiredMode, "ACTIVE");
  assert.equal(res.bridgeStatus, "OFFLINE");
  assert.equal(res.badgeLabel, "Termux Offline");
  assert.equal(res.lastCommandOk, false);
  assert.equal(res.lastError, "ECONNREFUSED");
});
