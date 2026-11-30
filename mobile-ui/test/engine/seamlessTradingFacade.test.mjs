import test from "node:test";
import assert from "node:assert/strict";

import { createRunnerStartController } from "../../src/session/runnerStartController.js";
import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";
import { createWakeLockBarController } from "../../src/session/wakeLockBarController.js";
import { createExecutionReceiptLedger } from "../../src/session/executionReceiptLedger.js";
import {
  createSeamlessTradingFacade,
  deriveAppTradingViewState,
} from "../../src/session/seamlessTradingFacade.js";

test("deriveAppTradingViewState hides transport internals behind app-level states", () => {
  const activeView = deriveAppTradingViewState({
    runnerState: {
      desiredMode: "ACTIVE",
      bridgeStatus: "LIVE",
      runnerState: "running",
      lastCommandOk: true,
    },
    fallbackItems: [],
  });
  assert.equal(activeView.mode, "ACTIVE");
  assert.equal(activeView.statusLabel, "Active");
  assert.doesNotMatch(activeView.statusDetail, /termux|http|bridge/i);

  const startingView = deriveAppTradingViewState({
    runnerState: {
      desiredMode: "ACTIVE",
      bridgeStatus: "OFFLINE",
      runnerState: "unknown",
      lastCommandOk: false,
    },
    fallbackItems: [],
  });
  assert.equal(startingView.mode, "NEEDS_ATTENTION");
  assert.equal(startingView.statusLabel, "Starting Engine");
});

test("createSeamlessTradingFacade coordinates toggle, wake lock bar, fallback queue, receipt ledger, tick loop, and guardrails", async () => {
  let runnerMode = "paused";
  const wakeCalls = [];
  const barTitles = [];

  const mockBridge = {
    getStatus: async () => ({
      status: "LIVE",
      connected: true,
      runnerState: runnerMode,
      source: "http",
      ageMs: 120,
      checkedAtMs: 75_000,
    }),
    sendCommand: async (command) => {
      runnerMode = command === "start" ? "running" : "paused";
      return { ok: true, command, data: { accepted: true } };
    },
  };

  const controller = createRunnerStartController({ bridgeClient: mockBridge });
  const queue = createInteractiveFallbackQueue({
    onExecuteInteractive: async () => ({ mode: "INTERACTIVE_WALLETCONNECT_FALLBACK", ok: true }),
  });
  const wakeController = createWakeLockBarController({
    initialEnabled: true,
    onBarUpdate: (bar) => barTitles.push(bar.title),
    wakeLockAdapter: {
      acquire: async () => {
        wakeCalls.push("acquire");
        return { ok: true };
      },
      release: async () => {
        wakeCalls.push("release");
        return { ok: true };
      },
    },
  });
  const ledger = createExecutionReceiptLedger();

  const facade = createSeamlessTradingFacade({
    startController: controller,
    fallbackQueue: queue,
    wakeLockController: wakeController,
    receiptLedger: ledger,
    autoStartTickLoop: true,
    tickIntervalMs: 60_000,
    getRules: () => [
      { id: "scoped-swap", chainId: 8453, amountInWei: "1000" },
      { id: "oversized-swap", chainId: 8453, amountInWei: "999999999" },
    ],
    unattendedExecutor: async (rule, ctx) => {
      if (rule.id === "scoped-swap") {
        return { ok: true, txHash: "0x999", idempotencyKey: `${ctx.tick}:${rule.id}` };
      }
      return { ok: false, reasons: ["SPEND_CAP_EXCEEDED"], idempotencyKey: `${ctx.tick}:${rule.id}` };
    },
    getActiveRuleCount: () => 2,
  });

  const enabledView = await facade.setAutonomousEnabled(true);
  assert.equal(enabledView.mode, "ACTIVE");
  assert.equal(enabledView.isEnabled, true);
  assert.equal(enabledView.wakeLockHeld, true);
  assert.equal(Boolean(enabledView.tickLoopState?.active), true);
  assert.match(enabledView.liveBar.title, /Live Trading · Wake Lock On · 2 rules/);
  assert.deepEqual(wakeCalls, ["acquire"]);

  facade.updateDeviceTelemetry({ batteryPct: 8, charging: false, network: "wifi" });
  const blockedByBattery = await facade.runUnattendedRule({ id: "scoped-swap", chainId: 8453 }, { tick: 1 });
  assert.equal(blockedByBattery.status, "GUARDRAIL_BLOCKED");
  assert.equal(facade.getReceipts({ outcome: "GUARDRAIL_BLOCKED" }).length, 1);

  facade.updateDeviceTelemetry({ batteryPct: 85, charging: false, network: "wifi" });
  const tickRes = await facade.runUnattendedTickNow();
  assert.equal(tickRes.executedCount, 1);
  assert.equal(tickRes.queuedCount, 1);

  const afterTickView = facade.getViewState();
  assert.equal(afterTickView.pendingApprovalCount, 1);
  assert.match(afterTickView.liveBar.title, /1 approval/);
  assert.equal(facade.getReceipts({ outcome: "EXECUTED_UNATTENDED" }).length, 1);

  const approved = await facade.approveAction("1:oversized-swap");
  assert.equal(approved.ok, true);
  assert.equal(facade.getViewState().pendingApprovalCount, 0);
  assert.equal(facade.getReceipts({ outcome: "APPROVED_EXECUTED" }).length, 1);

  const pausedView = await facade.setAutonomousEnabled(false);
  assert.equal(Boolean(pausedView.tickLoopState?.active), false);
  assert.ok(barTitles.length >= 2);
});
