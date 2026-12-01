import test from "node:test";
import assert from "node:assert/strict";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createScreenNavigator } from "../../src/session/screenNavigator.js";
import { createRetroBroadcastDeckBinding } from "../../src/session/retroBroadcastDeckBinding.js";

test("retroBroadcastDeckBinding synchronizes ticks, state mutations, channel switches, and MTV formatting", () => {
  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: {
      paused: false,
      maxTokenSlots: 3,
      rules: [
        {
          id: "gas-base",
          enabled: false,
          maxHoldMs: 10_000,
          cooldownMs: 0,
          manualTiming: { maxHoldManual: true, cooldownManual: false },
          loop: { enabled: false, maxLoops: 0 },
        },
      ],
      fallbackQueue: [{ id: "fb-1", reason: "CHAIN_OUT_OF_SCOPE" }],
    },
  });

  const navigator = createScreenNavigator({ initialScreen: "LIVE_TRADES" });
  const binding = createRetroBroadcastDeckBinding({ deckState, navigator });

  const updates = [];
  binding.subscribe((snap) => updates.push(snap.navState.activeScreen));

  const tickSnap = binding.onTick({
    nowMs: 20_000,
    bridgeStatus: "LIVE",
    trades: [
      {
        id: "tr-1",
        symbol: "ETH/USDC",
        side: "LONG",
        chainId: 8453,
        status: "ACTIVE",
        pnlText: "+1.85%",
        openedAtMs: 17_000,
        maxHoldMs: 6_000,
      },
    ],
    receipts: [{ id: "rx-1", status: "CONFIRMED" }],
  });

  assert.equal(tickSnap.navState.activeScreen, "LIVE_TRADES");
  assert.equal(tickSnap.navState.badges.activeTrades, 1);
  assert.equal(tickSnap.navState.badges.fallbackQueue, 1);
  assert.equal(tickSnap.navState.badges.expiringHolds, 1);
  assert.match(tickSnap.retroView.ticker, /ON-AIR/);
  assert.match(tickSnap.retroView.ticker, /ALERT:HOLD\(1\)/);

  deckState.setRuleEnabled("gas-base", true, 20_500);
  const switched = binding.switchChannel("TOP_UP_RULES");
  assert.equal(switched.ok, true);
  assert.equal(switched.snapshot.navState.activeScreen, "TOP_UP_RULES");
  assert.equal(switched.snapshot.retroView.primarySection.heading, "> TOP-UP RULE DECK");
  assert.match(switched.snapshot.retroView.primarySection.lines[0], /gas-base \[ON\]/);

  const back = binding.goBack();
  assert.equal(back.ok, true);
  assert.equal(back.snapshot.navState.activeScreen, "LIVE_TRADES");
  assert.ok(updates.length >= 3);

  binding.destroy();
});
