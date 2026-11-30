import { createTermuxRunnerBridgeClient } from "./termuxRunnerBridge.js";

export function formatBridgeUiSnapshot(bridgeStatus = null, { fallbackCount = 0, lastError = null } = {}) {
  const status = bridgeStatus?.status || "OFFLINE";
  const connected = Boolean(bridgeStatus?.connected);
  const runnerState = bridgeStatus?.runnerState || "unknown";
  const ageMs = bridgeStatus?.ageMs ?? null;
  const source = bridgeStatus?.source || "none";
  const checkedAtMs = bridgeStatus?.checkedAtMs ?? Date.now();

  let badgeLabel = "Termux Offline";
  if (status === "LIVE") {
    badgeLabel = runnerState === "paused" ? "Termux Paused" : "Termux Live";
  } else if (status === "STALE") {
    badgeLabel = "Termux Stale";
  }

  return {
    status,
    connected,
    badgeLabel,
    runnerState,
    source,
    ageMs,
    checkedAtMs,
    pendingFallbackCount: Number(fallbackCount || 0),
    lastError,
  };
}

export function createBridgeStatusSync({
  bridgeClient = null,
  bridgeOptions = {},
  pollIntervalMs = 5_000,
  getFallbackCount = () => 0,
  onSnapshot = null,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
} = {}) {
  const client = bridgeClient || createTermuxRunnerBridgeClient(bridgeOptions);
  const listeners = new Set();
  if (typeof onSnapshot === "function") {
    listeners.add(onSnapshot);
  }

  let currentSnapshot = formatBridgeUiSnapshot(null, {
    fallbackCount: getFallbackCount(),
    lastError: null,
  });
  let timerId = null;
  let inFlight = null;

  function emit(nextSnapshot) {
    currentSnapshot = nextSnapshot;
    for (const fn of listeners) {
      fn(currentSnapshot);
    }
    return currentSnapshot;
  }

  async function syncOnce() {
    if (inFlight) {
      return inFlight;
    }
    inFlight = (async () => {
      try {
        const rawStatus = await client.getStatus();
        const nextSnapshot = formatBridgeUiSnapshot(rawStatus, {
          fallbackCount: getFallbackCount(),
          lastError: null,
        });
        return emit(nextSnapshot);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const nextSnapshot = formatBridgeUiSnapshot(null, {
          fallbackCount: getFallbackCount(),
          lastError: errMsg,
        });
        return emit(nextSnapshot);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function start({ immediate = true } = {}) {
    if (timerId !== null) {
      return;
    }
    if (immediate) {
      void syncOnce();
    }
    if (typeof setIntervalFn === "function" && Number(pollIntervalMs) > 0) {
      timerId = setIntervalFn(() => {
        void syncOnce();
      }, Number(pollIntervalMs));
    }
  }

  function stop() {
    if (timerId !== null && typeof clearIntervalFn === "function") {
      clearIntervalFn(timerId);
    }
    timerId = null;
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot() {
    return { ...currentSnapshot };
  }

  function isRunning() {
    return timerId !== null;
  }

  return {
    syncOnce,
    start,
    stop,
    subscribe,
    getSnapshot,
    isRunning,
  };
}
