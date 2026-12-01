export const TRADING_SCREENS = Object.freeze([
  "LIVE_TRADES",
  "TOP_UP_RULES",
  "SLOTS_AND_TIMING",
  "FALLBACK_QUEUE",
  "RECEIPTS",
  "SECURITY",
]);

export function createScreenNavigator({
  initialScreen = "LIVE_TRADES",
  allowedScreens = TRADING_SCREENS,
} = {}) {
  const validScreens = new Set(
    (Array.isArray(allowedScreens) && allowedScreens.length > 0
      ? allowedScreens
      : TRADING_SCREENS
    ).map((s) => String(s).trim().toUpperCase()),
  );

  const normalizedInitial = String(initialScreen || "LIVE_TRADES")
    .trim()
    .toUpperCase();
  let activeScreen = validScreens.has(normalizedInitial)
    ? normalizedInitial
    : "LIVE_TRADES";
  const history = [];
  const listeners = new Set();

  function getState(badges = {}) {
    return {
      activeScreen,
      previousScreen: history.length > 0 ? history[history.length - 1] : null,
      historyLength: history.length,
      availableScreens: Array.from(validScreens),
      badges: {
        activeTrades: Number(badges.activeTrades ?? 0),
        fallbackQueue: Number(badges.fallbackQueue ?? 0),
        expiringHolds: Number(badges.expiringHolds ?? 0),
        slotsUsed: Number(badges.slotsUsed ?? 0),
        maxTokenSlots: Number(badges.maxTokenSlots ?? 0),
      },
    };
  }

  function notify(badges = {}) {
    const snap = getState(badges);
    for (const fn of listeners) {
      fn(snap);
    }
    return snap;
  }

  function switchScreen(nextScreen, badges = {}) {
    const target = String(nextScreen || "").trim().toUpperCase();
    if (!validScreens.has(target)) {
      return { ok: false, error: "UNKNOWN_SCREEN", state: getState(badges) };
    }
    if (target !== activeScreen) {
      history.push(activeScreen);
      activeScreen = target;
    }
    return { ok: true, state: notify(badges) };
  }

  function goBack(badges = {}) {
    if (history.length === 0) {
      return { ok: false, error: "HISTORY_EMPTY", state: getState(badges) };
    }
    activeScreen = history.pop();
    return { ok: true, state: notify(badges) };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    switchScreen,
    goBack,
    getState,
    subscribe,
  };
}
