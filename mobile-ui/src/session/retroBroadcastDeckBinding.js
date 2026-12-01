import { createLiveTradesScreenModel } from "./liveTradesScreenModel.js";
import { createScreenNavigator } from "./screenNavigator.js";
import { formatRetroScreenSections } from "./retroMtvLayoutFormatter.js";

export function createRetroBroadcastDeckBinding({
  deckState,
  navigator = createScreenNavigator({ initialScreen: "LIVE_TRADES" }),
  initialTrades = [],
  initialReceipts = [],
  initialBridgeStatus = "LIVE",
} = {}) {
  if (!deckState || typeof deckState.getState !== "function") {
    throw new Error("deckState with getState() is required");
  }

  let latestTickInput = {
    trades: Array.isArray(initialTrades) ? [...initialTrades] : [],
    receipts: Array.isArray(initialReceipts) ? [...initialReceipts] : [],
    bridgeStatus: initialBridgeStatus,
    nowMs: Date.now(),
  };

  const listeners = new Set();

  function buildBadges(screenModel) {
    const activeTrades = Array.isArray(screenModel.activeTrades) ? screenModel.activeTrades : [];
    const expiringHolds = activeTrades.filter((t) => Boolean(t.isHoldExpiringSoon)).length;
    return {
      activeTrades: Number(screenModel.summary?.activeTradeCount ?? 0),
      fallbackQueue: Number(screenModel.summary?.fallbackCount ?? 0),
      expiringHolds,
      slotsUsed: Number(screenModel.summary?.slotsUsed ?? 0),
      maxTokenSlots: Number(screenModel.summary?.maxTokenSlots ?? 0),
    };
  }

  function renderSnapshot() {
    const deckSnap = deckState.getState();
    const topUpSlice = {
      maxTokenSlots: deckSnap.maxTokenSlots,
      rules: deckSnap.rules,
      lastPlan: {
        selected: [],
        queuedOrSkipped: [],
        totalQualifying: 0,
      },
    };

    const screenModel = createLiveTradesScreenModel({
      trades: latestTickInput.trades,
      receipts: latestTickInput.receipts,
      fallbackQueue: deckSnap.fallbackQueue,
      topUpSlice,
      bridgeStatus: latestTickInput.bridgeStatus,
      paused: deckSnap.paused,
      nowMs: latestTickInput.nowMs,
    });

    const navState = navigator.getState(buildBadges(screenModel));
    const retroView = formatRetroScreenSections(screenModel, navState);

    return {
      updatedAtMs: latestTickInput.nowMs,
      deckState: deckSnap,
      screenModel,
      navState,
      retroView,
    };
  }

  function notify(snap) {
    for (const fn of listeners) {
      fn(snap);
    }
    return snap;
  }

  function onTick({
    trades = latestTickInput.trades,
    receipts = latestTickInput.receipts,
    bridgeStatus = latestTickInput.bridgeStatus,
    nowMs = Date.now(),
  } = {}) {
    latestTickInput = {
      trades: Array.isArray(trades) ? [...trades] : [],
      receipts: Array.isArray(receipts) ? [...receipts] : [],
      bridgeStatus,
      nowMs: Number(nowMs),
    };
    return notify(renderSnapshot());
  }

  function switchChannel(screenName) {
    const screenModel = createLiveTradesScreenModel({
      trades: latestTickInput.trades,
      receipts: latestTickInput.receipts,
      fallbackQueue: deckState.getState().fallbackQueue,
      topUpSlice: {
        maxTokenSlots: deckState.getState().maxTokenSlots,
        rules: deckState.getState().rules,
        lastPlan: { selected: [], queuedOrSkipped: [], totalQualifying: 0 },
      },
      bridgeStatus: latestTickInput.bridgeStatus,
      paused: deckState.getState().paused,
      nowMs: latestTickInput.nowMs,
    });
    const res = navigator.switchScreen(screenName, buildBadges(screenModel));
    if (res.ok) {
      notify(renderSnapshot());
    }
    return { ...res, snapshot: renderSnapshot() };
  }

  function goBack() {
    const res = navigator.goBack();
    if (res.ok) {
      notify(renderSnapshot());
    }
    return { ...res, snapshot: renderSnapshot() };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  const unsubscribeDeck =
    typeof deckState.subscribe === "function"
      ? deckState.subscribe(() => {
          notify(renderSnapshot());
        })
      : () => {};

  function destroy() {
    unsubscribeDeck();
    listeners.clear();
  }

  return {
    onTick,
    switchChannel,
    goBack,
    getSnapshot: renderSnapshot,
    subscribe,
    destroy,
  };
}
