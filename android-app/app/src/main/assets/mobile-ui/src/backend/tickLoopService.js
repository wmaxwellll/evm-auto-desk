import { createUnattendedRuleRunner } from "./unattendedRuleRunner.js";

export function createTickLoopService({
  ruleRunner = null,
  runnerOptions = {},
  getRules = () => [],
  getSessionsOverride = null,
  intervalMs = 10_000,
  onTickComplete = null,
  onTickError = null,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
  nowFn = () => Date.now(),
} = {}) {
  const runner = ruleRunner || createUnattendedRuleRunner({ ...runnerOptions, nowFn });

  let timerId = null;
  let inFlightTick = null;
  let totalTicks = 0;
  let skippedOverlaps = 0;
  let lastTickAtMs = null;
  let lastResult = null;
  let lastError = null;

  async function executeTick({ tickId = null } = {}) {
    if (inFlightTick) {
      skippedOverlaps += 1;
      return {
        skipped: true,
        reason: "TICK_IN_FLIGHT",
        skippedOverlaps,
      };
    }

    inFlightTick = (async () => {
      const startedAtMs = Number(nowFn());
      totalTicks += 1;
      const activeTickId = tickId || `loop-tick-${totalTicks}`;
      try {
        const rules = typeof getRules === "function" ? await getRules() : [];
        const sessionsOverride =
          typeof getSessionsOverride === "function" ? await getSessionsOverride() : null;
        const result = await runner.runTick({
          rules: Array.isArray(rules) ? rules : [],
          tickId: activeTickId,
          sessionsOverride,
        });
        lastTickAtMs = startedAtMs;
        lastResult = result;
        lastError = null;
        if (typeof onTickComplete === "function") {
          await onTickComplete(result);
        }
        return {
          skipped: false,
          result,
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        lastTickAtMs = startedAtMs;
        lastError = errMsg;
        if (typeof onTickError === "function") {
          await onTickError(err);
        }
        return {
          skipped: false,
          error: errMsg,
        };
      } finally {
        inFlightTick = null;
      }
    })();

    return inFlightTick;
  }

  function start({ immediate = true } = {}) {
    if (timerId !== null) {
      return;
    }
    if (immediate) {
      void executeTick();
    }
    if (typeof setIntervalFn === "function" && Number(intervalMs) > 0) {
      timerId = setIntervalFn(() => {
        void executeTick();
      }, Number(intervalMs));
    }
  }

  async function stop({ waitForInFlight = true } = {}) {
    if (timerId !== null && typeof clearIntervalFn === "function") {
      clearIntervalFn(timerId);
    }
    timerId = null;
    if (waitForInFlight && inFlightTick) {
      await inFlightTick;
    }
  }

  function getStatus() {
    return {
      running: timerId !== null,
      inFlight: inFlightTick !== null,
      intervalMs: Number(intervalMs),
      totalTicks,
      skippedOverlaps,
      lastTickAtMs,
      lastError,
      lastResult,
    };
  }

  return {
    start,
    stop,
    runNow: executeTick,
    getStatus,
  };
}
