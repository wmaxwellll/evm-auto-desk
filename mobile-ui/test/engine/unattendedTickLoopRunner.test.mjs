import test from "node:test";
import assert from "node:assert/strict";

import { createRunnerStartController } from "../../src/session/runnerStartController.js";
import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";
import { createWakeLockBarController } from "../../src/session/wakeLockBarController.js";
import { createExecutionReceiptLedger } from "../../src/session/executionReceiptLedger.js";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";
import { createUnattendedTickLoopRunner } from "../../src/session/unattendedTickLoopRunner.js";

test("createUnattendedTickLoopRunner skips when paused and executes unattended batch when enabled", async () => {
  let runnerMode = "paused";
  const mockBridge = {
    getStatus: async () => ({
      status: "LIVE",
      connected: true,
      runnerState: runnerMode,
      source: "http",
      ageMs: 50,
      checkedAtMs: 100_000,
    }),
    sendCommand: async (command) => {
      runnerMode = command === "start" ? "running" : "paused";
      return { ok: true, command, data: { accepted: true } };
    },
  };

  const controller = createRunnerStartController({ bridgeClient: mockBridge });
  const queue = createInteractiveFallbackQueue({
    onExecuteInteractive: async () => ({ ok: true }),
  });
  const wakeController = createWakeLockBarController({ initialEnabled: false });
  const ledger = createExecutionReceiptLedger();

  const facade = createSeamlessTradingFacade({
    startController: controller,
    fallbackQueue: queue,
    wakeLockController: wakeController,
    receiptLedger: ledger,
    unattendedExecutor: async (rule, ctx) => {
      if (rule.id === "r-ok") {
        return { ok: true, txHash: "0xdeadbeef", idempotencyKey: `${ctx.tick}:${rule.id}` };
      }
      return { ok: false, reasons: ["TARGET_NOT_ALLOWLISTED"], idempotencyKey: `${ctx.tick}:${rule.id}` };
    },
  });

  let activeRules = [{ id: "r-ok", chainId: 8453 }, { id: "r-fallback", chainId: 8453 }];
  const completed = [];
  const runner = createUnattendedTickLoopRunner({
    facade,
    getRules: () => activeRules,
    onTickComplete: (info) => completed.push(info),
  });

  const pausedTick = await runner.runNow();
  assert.equal(pausedTick.skipped, true);
  assert.equal(pausedTick.reason, "PAUSED");

  await facade.setAutonomousEnabled(true);
  const activeTick = await runner.runNow();
  assert.equal(activeTick.skipped, false);
  assert.equal(activeTick.executedCount, 1);
  assert.equal(activeTick.queuedCount, 1);
  assert.equal(facade.getViewState().pendingApprovalCount, 1);
  assert.equal(facade.getReceipts({ outcome: "EXECUTED_UNATTENDED" }).length, 1);
  assert.equal(completed.length, 2);
});
