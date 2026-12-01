import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDeckStateController,
  createAtomicJsonStorage,
} from "../../src/session/deckStateController.js";

test("deckStateController updates rules, manual timing, slots, fallback queue, global pause, and persists to disk", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "evm-deck-state-"));
  const filePath = path.join(tmpDir, "deck-state.json");
  const storage = createAtomicJsonStorage(filePath);

  const deck = createDeckStateController({
    storage,
    initialState: {
      paused: false,
      maxTokenSlots: 2,
      rules: [
        {
          id: "gas-base",
          enabled: false,
          maxHoldMs: 0,
          cooldownMs: 0,
          manualTiming: { maxHoldManual: false, cooldownManual: false },
          loop: { enabled: false, maxLoops: 0 },
        },
      ],
      fallbackQueue: [
        { id: "fb-1", reason: "CHAIN_OUT_OF_SCOPE", chainId: 137 },
        { id: "fb-2", reason: "SPEND_CAP_EXCEEDED", chainId: 8453 },
      ],
    },
  });

  deck.setRuleEnabled("gas-base", true, 10_000);
  deck.setRuleLoop("gas-base", { enabled: true, maxLoops: 3 }, 10_500);
  deck.setRuleManualTiming(
    "gas-base",
    { maxHoldManual: true, maxHoldMs: 45_000, cooldownManual: true, cooldownMs: 15_000 },
    11_000,
  );
  deck.setMaxTokenSlots(4, 11_500);
  deck.approveFallbackItem("fb-1", "approved on retry", 12_000);
  deck.rejectFallbackItem("fb-2", "out of policy", 12_500);
  deck.setGlobalPaused(true, 13_000);

  const reloaded = createDeckStateController({ storage });
  const snap = reloaded.getState();

  assert.equal(snap.paused, true);
  assert.equal(snap.maxTokenSlots, 4);
  assert.equal(snap.rules[0].enabled, true);
  assert.deepEqual(snap.rules[0].loop, { enabled: true, maxLoops: 3 });
  assert.equal(snap.rules[0].maxHoldMs, 45_000);
  assert.equal(snap.rules[0].cooldownMs, 15_000);
  assert.deepEqual(snap.rules[0].manualTiming, {
    maxHoldManual: true,
    cooldownManual: true,
  });
  assert.equal(snap.fallbackQueue.length, 0);
  assert.equal(snap.decisions.length, 2);
  assert.equal(snap.decisions[0].action, "APPROVED");
  assert.equal(snap.decisions[1].action, "REJECTED");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
