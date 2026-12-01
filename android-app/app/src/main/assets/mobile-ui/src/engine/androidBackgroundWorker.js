import { runBoundedRuleTick } from "./backgroundRuleRunner.js";

export function createAndroidBackgroundWorker({
  intervalMs = 60_000,
  tickInputProvider = null,
  loadStateFn = null,
  saveStateFn = null,
  onTickResult = null,
  onError = null,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
} = {}) {
  let memoryState = null;
  let timerId = null;
  let running = false;
  let tickQueue = Promise.resolve();

  async function readPersistedState() {
    if (typeof loadStateFn === "function") {
      const loaded = await loadStateFn();
      if (loaded !== undefined && loaded !== null) {
        memoryState = loaded;
      }
    }
    return memoryState;
  }

  async function writePersistedState(nextState) {
    memoryState = nextState;
    if (typeof saveStateFn === "function") {
      await saveStateFn(nextState);
    }
    return nextState;
  }

  async function executeSingleTick(overrideInput = {}) {
    const runTask = async () => {
      const persisted = await readPersistedState();
      const provided =
        typeof tickInputProvider === "function"
          ? await tickInputProvider({ persistedState: persisted, nowMs: overrideInput?.nowMs ?? Date.now() })
          : {};

      const mergedInput = {
        ...(persisted && typeof persisted === "object" ? persisted : {}),
        ...(provided && typeof provided === "object" ? provided : {}),
        ...(overrideInput && typeof overrideInput === "object" ? overrideInput : {}),
        nowMs: overrideInput?.nowMs ?? provided?.nowMs ?? Date.now(),
      };

      const result = await runBoundedRuleTick(mergedInput);

      const nextPersistedState = {
        ...(mergedInput && typeof mergedInput === "object" ? mergedInput : {}),
        lastTickAtMs: mergedInput.nowMs,
        lastTickResult: result,
      };

      await writePersistedState(nextPersistedState);

      if (typeof onTickResult === "function") {
        await onTickResult(result, nextPersistedState);
      }

      return {
        result,
        persistedState: nextPersistedState,
      };
    };

    tickQueue = tickQueue.then(runTask, runTask);
    return tickQueue;
  }

  function start({ runImmediately = false } = {}) {
    if (running) return { running: true, intervalMs };
    running = true;

    if (runImmediately) {
      executeSingleTick().catch((err) => {
        if (typeof onError === "function") onError(err);
      });
    }

    const ms = Math.max(250, Number(intervalMs) || 60_000);
    timerId = setIntervalFn(() => {
      if (!running) return;
      executeSingleTick().catch((err) => {
        if (typeof onError === "function") onError(err);
      });
    }, ms);

    return { running: true, intervalMs: ms };
  }

  function stop() {
    running = false;
    if (timerId !== null && timerId !== undefined) {
      clearIntervalFn(timerId);
      timerId = null;
    }
    return { running: false };
  }

  function getStatus() {
    return {
      running,
      intervalMs: Number(intervalMs) || 60_000,
      hasPersistedState: memoryState !== null,
    };
  }

  return {
    start,
    stop,
    runOnce: executeSingleTick,
    readPersistedState,
    writePersistedState,
    getStatus,
  };
}
