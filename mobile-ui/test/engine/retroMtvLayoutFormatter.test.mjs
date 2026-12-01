import test from "node:test";
import assert from "node:assert/strict";
import { createLiveTradesScreenModel } from "../../src/session/liveTradesScreenModel.js";
import { createScreenNavigator } from "../../src/session/screenNavigator.js";
import {
  formatRetroChannelHeader,
  formatRetroTickerChyron,
  formatRetroScreenSections,
} from "../../src/session/retroMtvLayoutFormatter.js";

test("retroMtvLayoutFormatter formats MTV channel header, ticker chyron, and active screen sections", () => {
  const nav = createScreenNavigator({ initialScreen: "LIVE_TRADES" });
  const screenModel = createLiveTradesScreenModel({
    nowMs: 50_000,
    bridgeStatus: "LIVE",
    paused: false,
    trades: [
      {
        id: "t-1",
        symbol: "ETH/USDC",
        side: "LONG",
        chainId: 8453,
        status: "ACTIVE",
        pnlText: "+2.10%",
        openedAtMs: 46_000,
        maxHoldMs: 8_000,
      },
    ],
    fallbackQueue: [{ id: "fb-1", reason: "CHAIN_OUT_OF_SCOPE" }],
    receipts: [{ id: "rx-1", status: "CONFIRMED" }],
    topUpSlice: {
      maxTokenSlots: 3,
      rules: [
        {
          id: "rule-base-gas",
          enabled: true,
          maxHoldMs: 12_000,
          cooldownMs: 0,
          manualTiming: { maxHoldManual: true, cooldownManual: true },
          loop: { enabled: false, maxLoops: 0 },
        },
      ],
      lastPlan: {
        selected: [{ ruleId: "rule-base-gas" }],
        queuedOrSkipped: [],
        totalQualifying: 1,
      },
    },
  });

  const navState = nav.getState({
    activeTrades: screenModel.summary.activeTradeCount,
    fallbackQueue: screenModel.summary.fallbackCount,
    expiringHolds: 1,
    slotsUsed: screenModel.summary.slotsUsed,
    maxTokenSlots: screenModel.summary.maxTokenSlots,
  });

  const header = formatRetroChannelHeader(navState, screenModel);
  assert.equal(header.channelCode, "CH-01");
  assert.match(header.topLine, /CH-01 \/\/ LIVE TRADES/);
  assert.match(header.topLine, /SLOTS:\[1\/3\]/);

  const ticker = formatRetroTickerChyron(screenModel, navState);
  assert.match(ticker, /ON-AIR/);
  assert.match(ticker, /ALERT:HOLD\(1\)/);

  const liveView = formatRetroScreenSections(screenModel, navState);
  assert.equal(liveView.primarySection.heading, "> ACTIVE TRADES & POSITIONS");
  assert.match(liveView.primarySection.lines[0], /ETH\/USDC LONG CH:8453 \+2\.10% \[ACTIVE\] HOLD:4s!/);
  assert.equal(liveView.switcher.find((s) => s.screen === "LIVE_TRADES")?.active, true);

  nav.switchScreen("SLOTS_AND_TIMING");
  const timingView = formatRetroScreenSections(screenModel, nav.getState());
  assert.equal(timingView.activeScreen, "SLOTS_AND_TIMING");
  assert.equal(timingView.primarySection.heading, "> SLOTS & MANUAL TIMING DECK");
  assert.match(timingView.primarySection.lines[1], /HOLD:MAN\(12000ms\) CD:MAN\(0ms\)/);
});
