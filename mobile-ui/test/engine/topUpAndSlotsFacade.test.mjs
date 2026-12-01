import test from "node:test";
import assert from "node:assert/strict";
import { createTopUpAndSlotsController } from "../../src/session/topUpAndSlotsFacade.js";

test("topUpAndSlotsController supports optional manual control for maxHoldMs and cooldownMs", () => {
  const ctrl = createTopUpAndSlotsController({ maxTokenSlots: 2 });

  ctrl.upsertRule({
    id: "eth-base-manual-opt",
    walletId: "wallet-alpha",
    chainId: 8453,
    tokenAddress: "NATIVE",
    minBalanceRaw: "500",
    topUpAmountRaw: "200",
    maxHoldMs: 10_000,
    cooldownMs: 20_000,
    maxHoldManual: false,
    cooldownManual: false,
    enabled: true,
    loopEnabled: true,
    maxLoops: 5,
  });

  // With manual options off, default cooldown (15_000ms) applies: held 10s ago is within default 300s hold,
  // but lastTopUpAtMs 15_000 at nowMs 20_000 (5s elapsed < 15s default cooldown) is blocked.
  const defaultBlocked = ctrl.evaluateSingle("eth-base-manual-opt", {
    currentBalanceRaw: "100",
    heldSinceMs: 10_000,
    lastTopUpAtMs: 15_000,
    nowMs: 20_000,
    allowedChainIds: [8453],
  });
  assert.equal(defaultBlocked.allowed, false);
  assert.ok(defaultBlocked.reasons.includes("TOP_UP_COOLDOWN_ACTIVE"));

  // Turn on manual cooldown override with cooldownMs = 0, and manual max hold override with maxHoldMs = 5_000
  const enabledManual = ctrl.setManualTimingOption("eth-base-manual-opt", {
    cooldownManual: true,
    cooldownMs: 0,
    maxHoldManual: true,
    maxHoldMs: 5_000,
  });
  assert.equal(enabledManual.ok, true);
  assert.equal(enabledManual.rule.manualTiming.cooldownManual, true);
  assert.equal(enabledManual.rule.manualTiming.maxHoldManual, true);

  // Now heldSinceMs = 10_000 at nowMs = 20_000 (10s > 5s manual maxHoldMs) triggers MAX_HOLD_EXCEEDED
  const manualHoldExceeded = ctrl.evaluateSingle("eth-base-manual-opt", {
    currentBalanceRaw: "100",
    heldSinceMs: 10_000,
    lastTopUpAtMs: 15_000,
    nowMs: 20_000,
    allowedChainIds: [8453],
  });
  assert.equal(manualHoldExceeded.allowed, false);
  assert.ok(manualHoldExceeded.reasons.includes("MAX_HOLD_EXCEEDED"));
  assert.ok(!manualHoldExceeded.reasons.includes("TOP_UP_COOLDOWN_ACTIVE"));

  // Raise manual maxHoldMs to 30_000 -> passes both cooldown (0ms) and max hold (30_000ms)
  ctrl.setManualTimingOption("eth-base-manual-opt", { maxHoldMs: 30_000 });
  const allowedWithManual = ctrl.evaluateSingle("eth-base-manual-opt", {
    currentBalanceRaw: "100",
    heldSinceMs: 10_000,
    lastTopUpAtMs: 15_000,
    nowMs: 20_000,
    allowedChainIds: [8453],
  });
  assert.equal(allowedWithManual.allowed, true);
});
