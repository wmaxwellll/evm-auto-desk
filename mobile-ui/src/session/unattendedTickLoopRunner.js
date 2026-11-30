function createFallbackTickLoop({ intervalMs = 5000, onTick }) {
  let timer = null;
  let running = false;
  let active = false;
  let tickCount = 0;

  async function runNow(meta = {}) {
    if (running) {
      return { skipped: true, reason: "OVERLAP" };
    }
    running = true;
    tickCount += 1;
    const tick = meta.tick ?? tickCount;
    const startedAtMs = meta.startedAtMs ?? Date.now();
    try {
      return await onTick({
        tick,
        startedAtMs,
        nowMs: Date.now(),
      });
    } finally {
      running = false;
    }
  }

  function start(opts = {}) {
    stop();
    active = true;
    const ms = Math.max(10, Number(opts.intervalMs ?? intervalMs));
    timer = setInterval(() => {
      void runNow();
    }, ms);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
  }

  function stop() {
    active = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getState() {
    return {
      running,
      active,
      tickCount,
      intervalMs,
    };
  }

  return { start, stop, runNow, getState };
}

export function createUnattendedTickLoopRunner({
  facade,
  getRules = null,
  intervalMs = 5000,
  tickLoop = null,
  onTickComplete = null,
} = {}) {
  if (!facade || typeof facade.runUnattendedBatch !== "function") {
    throw new Error("createUnattendedTickLoopRunner requires a facade with runUnattendedBatch");
  }

  let lastSummary = null;
  let lastOutcomes = [];

  async function executeTick({ tick, startedAtMs, nowMs }) {
    const view = typeof facade.getViewState === "function" ? facade.getViewState() : null;
    if (view && view.isEnabled === false) {
      lastSummary = `Tick #${tick}: paused`;
      lastOutcomes = [];
      if (typeof onTickComplete === "function") {
        onTickComplete({ tick, skipped: true, reason: "PAUSED", summary: lastSummary, outcomes: [] });
      }
      return { tick, skipped: true, reason: "PAUSED", summary: lastSummary, outcomes: [] };
    }

    const rules = typeof getRules === "function" ? await getRules({ tick, startedAtMs, nowMs }) : [];
    const list = Array.isArray(rules) ? rules : [];
    const outcomes = await facade.runUnattendedBatch(list, { tick, startedAtMs, nowMs });

    const executedCount = outcomes.filter((o) => o && o.status === "EXECUTED_UNATTENDED").length;
    const queuedCount = outcomes.filter((o) => o && o.status === "QUEUED_FALLBACK").length;
    const blockedCount = outcomes.filter(
      (o) =>
        o &&
        o.status !== "EXECUTED_UNATTENDED" &&
        o.status !== "QUEUED_FALLBACK" &&
        o.status !== "PAUSED",
    ).length;

    lastOutcomes = outcomes;
    lastSummary = `Tick #${tick}: ${executedCount} ran, ${queuedCount} queued, ${blockedCount} held`;

    const payload = {
      tick,
      skipped: false,
      summary: lastSummary,
      outcomes,
      executedCount,
      queuedCount,
      blockedCount,
    };

    if (typeof onTickComplete === "function") {
      onTickComplete(payload);
    }
    return payload;
  }

  const loop = tickLoop || createFallbackTickLoop({ intervalMs, onTick: executeTick });

  return {
    start: (opts) => loop.start(opts),
    stop: () => loop.stop(),
    runNow: (opts) => loop.runNow(opts),
    getState: () => loop.getState(),
    getLastSummary: () => lastSummary,
    getLastOutcomes: () => [...lastOutcomes],
  };
}
