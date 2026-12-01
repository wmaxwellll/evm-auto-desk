import { createTermuxRunnerBridgeClient } from "./termuxRunnerBridge.js";
import { createBridgeStatusSync } from "./bridgeStatusSync.js";

export function createRunnerStartController({
  bridgeClient = null,
  statusSync = null,
  bridgeOptions = {},
  onStateChange = null,
} = {}) {
  const client = bridgeClient || createTermuxRunnerBridgeClient(bridgeOptions);
  const sync = statusSync || createBridgeStatusSync({ bridgeClient: client });
  const listeners = new Set();
  if (typeof onStateChange === "function") {
    listeners.add(onStateChange);
  }

  let controllerState = {
    desiredMode: "PAUSED",
    bridgeStatus: "OFFLINE",
    runnerState: "unknown",
    badgeLabel: "Termux Offline",
    lastCommand: null,
    lastCommandOk: null,
    lastError: null,
  };

  function emit(nextState) {
    controllerState = nextState;
    for (const fn of listeners) {
      fn(controllerState);
    }
    return { ...controllerState };
  }

  async function refreshStatus() {
    const snap = typeof sync.syncOnce === "function" ? await sync.syncOnce() : sync.getSnapshot?.();
    const isRunning = snap?.connected && snap?.runnerState === "running";
    return emit({
      ...controllerState,
      desiredMode: isRunning ? "ACTIVE" : controllerState.desiredMode,
      bridgeStatus: snap?.status || "OFFLINE",
      runnerState: snap?.runnerState || "unknown",
      badgeLabel: snap?.badgeLabel || "Termux Offline",
      lastError: snap?.lastError || null,
    });
  }

  async function setRunning(shouldRun, payload = {}) {
    const command = shouldRun ? "start" : "pause";
    const nextDesired = shouldRun ? "ACTIVE" : "PAUSED";
    const cmdResult = await client.sendCommand(command, payload);

    if (!cmdResult || !cmdResult.ok) {
      const snap = typeof sync.syncOnce === "function" ? await sync.syncOnce() : sync.getSnapshot?.();
      return emit({
        ...controllerState,
        desiredMode: nextDesired,
        bridgeStatus: snap?.status || "OFFLINE",
        runnerState: snap?.runnerState || "unknown",
        badgeLabel: snap?.badgeLabel || "Termux Offline",
        lastCommand: command,
        lastCommandOk: false,
        lastError: cmdResult?.error || "BRIDGE_COMMAND_FAILED",
      });
    }

    const snap = typeof sync.syncOnce === "function" ? await sync.syncOnce() : sync.getSnapshot?.();
    return emit({
      ...controllerState,
      desiredMode: nextDesired,
      bridgeStatus: snap?.status || "LIVE",
      runnerState: snap?.runnerState || (shouldRun ? "running" : "paused"),
      badgeLabel: snap?.badgeLabel || (shouldRun ? "Termux Live" : "Termux Paused"),
      lastCommand: command,
      lastCommandOk: true,
      lastError: null,
    });
  }

  function startSync(opts = {}) {
    if (typeof sync.start === "function") {
      sync.start(opts);
    }
  }

  function stopSync() {
    if (typeof sync.stop === "function") {
      sync.stop();
    }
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
    return { ...controllerState };
  }

  return {
    refreshStatus,
    setRunning,
    startSync,
    stopSync,
    subscribe,
    getState,
  };
}
