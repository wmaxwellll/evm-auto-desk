import test from "node:test";
import assert from "node:assert/strict";

import { createRunnerStartController } from "../../src/session/runnerStartController.js";
import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";
import { createWakeLockBarController } from "../../src/session/wakeLockBarController.js";
import { createExecutionReceiptLedger } from "../../src/session/executionReceiptLedger.js";
import { createDeviceGuardrailsController } from "../../src/session/deviceGuardrailsController.js";
import { createSeamlessTradingFacade } from "../../src/session/seamlessTradingFacade.js";

test("end-to-end autonomous desk cycle enforces guardrails, queues out-of-scope rules, and records receipts", async () => {
  let runnerMode = "paused";
  const bridge = {
    getStatus: async () => ({
      status: "LIVE",
      connected: true,
      runnerState: runnerMode,
      source: "http",
      ageMs: 25,
      checkedAtMs: 200_000,
    }),
    sendCommand: async (command) => {
      runnerMode = command === "start" ? "running" : "paused";
      return { ok: true, command, data: { accepted: true } };
    },
  };

  const facade = createSeamlessTradingFacade({
    startController: createRunnerStartController({ bridgeClient: bridge }),
    fallbackQueue: createInteractiveFallbackQueue({
      onExecuteInteractive: async () => ({ ok: true, txHash: "0xinteractive1" }),
    }),
    wakeLockController: createWakeLockBarController({
      initialEnabled: true,
      wakeLockAdapter: {
        acquire: async () => ({ ok: true }),
        release: async () => ({ ok: true }),
      },
    }),
    receiptLedger: createExecutionReceiptLedger(),
    guardrailsController: createDeviceGuardrailsController({ minBatteryPct: 15 }),
    autoStartTickLoop: true,
    tickIntervalMs: 60_000,
    getActiveRuleCount: () => 2,
    getRules: () => [
      { id: "rule-auto", chainId: 8453, amountInWei: "500" },
      { id: "rule-manual", chainId: 8453, amountInWei: "500000000" },
    ],
    unattendedExecutor: async (rule, ctx) => {
      if (rule.id === "rule-auto") {
        return { ok: true, txHash: "0xauto1", idempotencyKey: `tick-${ctx.tick}-${rule.id}` };
      }
      return {
        ok: false,
        reasons: ["SELECTOR_NOT_IN_SESSION"],
        idempotencyKey: `tick-${ctx.tick}-${rule.id}`,
      };
    },
  });

  const beforeStart = await facade.runUnattendedTickNow();
  assert.equal(beforeStart.skipped, true);
  assert.equal(beforeStart.reason, "PAUSED");

  await facade.setAutonomousEnabled(true);
  facade.updateDeviceTelemetry({ batteryPct: 80, charging: false, network: "wifi" });

  const tickOne = await facade.runUnattendedTickNow();
  assert.equal(tickOne.executedCount, 1);
  assert.equal(tickOne.queuedCount, 1);

  facade.updateDeviceTelemetry({ batteryPct: 10, charging: false, network: "wifi" });
  const blockedRule = await facade.runUnattendedRule(
    { id: "rule-auto", chainId: 8453 },
    { tick: 99 },
  );
  assert.equal(blockedRule.status, "GUARDRAIL_BLOCKED");

  const receipts = facade.getReceipts();
  assert.ok(receipts.some((r) => r.outcome === "EXECUTED_UNATTENDED"));
  assert.ok(receipts.some((r) => r.outcome === "QUEUED_FALLBACK"));
  assert.ok(receipts.some((r) => r.outcome === "GUARDRAIL_BLOCKED"));

  await facade.setAutonomousEnabled(false);
  assert.equal(facade.getViewState().mode, "PAUSED");
});
