import { execFile } from "node:child_process";

export function createTermuxWakeLockAdapter({
  execFileFn = execFile,
  acquireCmd = "termux-wake-lock",
  releaseCmd = "termux-wake-unlock",
} = {}) {
  function runCmd(cmd) {
    return new Promise((resolve) => {
      execFileFn(cmd, [], { timeout: 5_000 }, (err, stdout = "", stderr = "") => {
        if (err) {
          resolve({
            ok: false,
            error: err.message || String(err),
            stderr: String(stderr || "").trim(),
          });
          return;
        }
        resolve({
          ok: true,
          stdout: String(stdout || "").trim(),
        });
      });
    });
  }

  return {
    acquire: () => runCmd(acquireCmd),
    release: () => runCmd(releaseCmd),
  };
}

export function formatLiveBarNotification({
  mode = "PAUSED",
  wakeLockEnabled = false,
  wakeLockHeld = false,
  activeRuleCount = 0,
  pendingApprovalCount = 0,
  lastTickSummary = null,
} = {}) {
  const modeText =
    mode === "ACTIVE"
      ? "Live Trading"
      : mode === "SYNCING"
        ? "Syncing"
        : mode === "NEEDS_ATTENTION"
          ? "Needs Attention"
          : "Paused";

  const wakeText = wakeLockHeld
    ? "Wake Lock On"
    : wakeLockEnabled
      ? "Wake Lock Pending"
      : "Wake Lock Off";

  const parts = [modeText, wakeText];
  if (activeRuleCount > 0) {
    parts.push(`${activeRuleCount} rule${activeRuleCount === 1 ? "" : "s"}`);
  }
  if (pendingApprovalCount > 0) {
    parts.push(`${pendingApprovalCount} approval${pendingApprovalCount === 1 ? "" : "s"}`);
  }

  const title = parts.join(" · ");
  const body =
    lastTickSummary ||
    (mode === "ACTIVE"
      ? "Background execution active for scoped rules."
      : "Background trading is standing by.");

  return {
    id: "live-trading-bar",
    ongoing: mode === "ACTIVE" || wakeLockHeld,
    title,
    body,
    mode,
    wakeLockEnabled: Boolean(wakeLockEnabled),
    wakeLockHeld: Boolean(wakeLockHeld),
    activeRuleCount: Number(activeRuleCount || 0),
    pendingApprovalCount: Number(pendingApprovalCount || 0),
  };
}

export function createWakeLockBarController({
  wakeLockAdapter = null,
  initialEnabled = false,
  onBarUpdate = null,
  onStateChange = null,
} = {}) {
  const adapter = wakeLockAdapter || createTermuxWakeLockAdapter();
  const listeners = new Set();
  if (typeof onStateChange === "function") {
    listeners.add(onStateChange);
  }

  let state = {
    wakeLockEnabled: Boolean(initialEnabled),
    wakeLockHeld: false,
    tradingActive: false,
    mode: "PAUSED",
    activeRuleCount: 0,
    pendingApprovalCount: 0,
    lastTickSummary: null,
    lastError: null,
    bar: formatLiveBarNotification({
      mode: "PAUSED",
      wakeLockEnabled: Boolean(initialEnabled),
      wakeLockHeld: false,
    }),
  };

  function emit(nextState) {
    const bar = formatLiveBarNotification({
      mode: nextState.mode,
      wakeLockEnabled: nextState.wakeLockEnabled,
      wakeLockHeld: nextState.wakeLockHeld,
      activeRuleCount: nextState.activeRuleCount,
      pendingApprovalCount: nextState.pendingApprovalCount,
      lastTickSummary: nextState.lastTickSummary,
    });
    state = { ...nextState, bar };
    if (typeof onBarUpdate === "function") {
      onBarUpdate(state.bar);
    }
    for (const fn of listeners) {
      fn(state);
    }
    return { ...state, bar: { ...state.bar } };
  }

  async function reconcileWakeLock(shouldHold) {
    if (shouldHold && !state.wakeLockHeld) {
      const res = await adapter.acquire();
      if (!res?.ok) {
        return emit({
          ...state,
          wakeLockHeld: false,
          lastError: res?.error || "WAKE_LOCK_ACQUIRE_FAILED",
        });
      }
      return emit({
        ...state,
        wakeLockHeld: true,
        lastError: null,
      });
    }

    if (!shouldHold && state.wakeLockHeld) {
      const res = await adapter.release();
      if (!res?.ok) {
        return emit({
          ...state,
          lastError: res?.error || "WAKE_LOCK_RELEASE_FAILED",
        });
      }
      return emit({
        ...state,
        wakeLockHeld: false,
        lastError: null,
      });
    }

    return emit({ ...state });
  }

  async function setWakeLockEnabled(enabled) {
    const nextEnabled = Boolean(enabled);
    state = { ...state, wakeLockEnabled: nextEnabled };
    return reconcileWakeLock(nextEnabled && state.tradingActive);
  }

  async function syncTradingContext({
    mode = state.mode,
    tradingActive = mode === "ACTIVE",
    activeRuleCount = state.activeRuleCount,
    pendingApprovalCount = state.pendingApprovalCount,
    lastTickSummary = state.lastTickSummary,
  } = {}) {
    state = {
      ...state,
      mode,
      tradingActive: Boolean(tradingActive),
      activeRuleCount: Number(activeRuleCount || 0),
      pendingApprovalCount: Number(pendingApprovalCount || 0),
      lastTickSummary,
    };
    return reconcileWakeLock(state.wakeLockEnabled && state.tradingActive);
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

  function getState() {
    return { ...state, bar: { ...state.bar } };
  }

  return {
    setWakeLockEnabled,
    syncTradingContext,
    subscribe,
    getState,
  };
}
