import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDeckStateController,
  createAtomicJsonStorage,
} from "../../src/session/deckStateController.js";
import { createScreenNavigator } from "../../src/session/screenNavigator.js";
import { createRetroBroadcastDeckBinding } from "../../src/session/retroBroadcastDeckBinding.js";
import { createDeckActionDispatcher } from "../../src/session/deckActionDispatcher.js";

test("deckActionDispatcher dispatches deck commands, persists state across restart, and updates retro view", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "evm-deck-dispatch-"));
  const filePath = path.join(tmpDir, "session-state.json");
  const storage = createAtomicJsonStorage(filePath);

  const deckState = createDeckStateController({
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
      fallbackQueue: [{ id: "fb-9", reason: "SESSION_SCOPE_MISMATCH" }],
    },
  });

  const navigator = createScreenNavigator({ initialScreen: "LIVE_TRADES" });
  const binding = createRetroBroadcastDeckBinding({ deckState, navigator });
  const dispatcher = createDeckActionDispatcher({ deckState, binding });

  assert.equal(dispatcher.dispatch({ type: "BOGUS_ACTION" }).ok, false);
  assert.equal(dispatcher.dispatch({ type: "SET_RULE_ENABLED", payload: {} }).ok, false);

  const r1 = dispatcher.dispatch({
    type: "SET_RULE_ENABLED",
    payload: { ruleId: "gas-base", enabled: true },
    nowMs: 30_000,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.snapshot.deckState.rules[0].enabled, true);

  const r2 = dispatcher.dispatch({
    type: "SET_RULE_MANUAL_TIMING",
    payload: {
      ruleId: "gas-base",
      maxHoldManual: true,
      maxHoldMs: 25_000,
      cooldownManual: true,
      cooldownMs: 5_000,
    },
    nowMs: 30_100,
  });
  assert.equal(r2.ok, true);

  const r3 = dispatcher.dispatch({
    type: "APPROVE_FALLBACK",
    payload: { itemId: "fb-9", note: "verified chain" },
    nowMs: 30_200,
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.snapshot.deckState.fallbackQueue.length, 0);

  const r4 = dispatcher.dispatch({
    type: "SET_GLOBAL_PAUSED",
    payload: { paused: true },
    nowMs: 30_300,
  });
  assert.equal(r4.ok, true);
  assert.match(r4.snapshot.retroView.ticker, /HOLD-DECK/);

  const r5 = dispatcher.dispatch({
    type: "SWITCH_CHANNEL",
    payload: { screen: "TOP_UP_RULES" },
  });
  assert.equal(r5.ok, true);
  assert.equal(r5.snapshot.navState.activeScreen, "TOP_UP_RULES");
  assert.match(r5.snapshot.retroView.primarySection.lines[0], /HOLD:MAN\(25000ms\) CD:MAN\(5000ms\)/);

  // Verify persistence across a fresh controller load
  const reloaded = createDeckStateController({ storage });
  const persistedSnap = reloaded.getState();
  assert.equal(persistedSnap.paused, true);
  assert.equal(persistedSnap.rules[0].enabled, true);
  assert.equal(persistedSnap.rules[0].maxHoldMs, 25_000);
  assert.equal(persistedSnap.decisions.length, 1);

  binding.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
