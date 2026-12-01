import fs from "node:fs";
import path from "node:path";

function toNonNegativeInt(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

export function createAtomicJsonStorage(filePath) {
  const resolvedPath = path.resolve(filePath);
  const dir = path.dirname(resolvedPath);

  function cleanupStaleTemps() {
    if (!fs.existsSync(dir)) return;
    const prefix = `${path.basename(resolvedPath)}.tmp.`;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(prefix)) {
        try {
          fs.unlinkSync(path.join(dir, entry));
        } catch {
          // Ignore cleanup errors on concurrent temp files
        }
      }
    }
  }

  function load() {
    if (!fs.existsSync(resolvedPath)) return null;
    const raw = fs.readFileSync(resolvedPath, "utf8");
    return JSON.parse(raw);
  }

  function save(snapshot) {
    fs.mkdirSync(dir, { recursive: true });
    cleanupStaleTemps();
    const tmpPath = `${resolvedPath}.tmp.${process.pid}.${Date.now()}`;
    const payload = JSON.stringify(snapshot, null, 2);
    const fd = fs.openSync(tmpPath, "w");
    try {
      fs.writeSync(fd, payload, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, resolvedPath);
    return snapshot;
  }

  return { load, save, path: resolvedPath };
}

export function createDeckStateController({
  initialState = {},
  storage = null,
  autoPersist = true,
} = {}) {
  const loaded = storage && typeof storage.load === "function" ? storage.load() : null;
  const seed = loaded && typeof loaded === "object" ? loaded : initialState;

  let state = {
    paused: Boolean(seed.paused ?? false),
    maxTokenSlots: toNonNegativeInt(seed.maxTokenSlots ?? seed.topUpSlice?.maxTokenSlots ?? 1, 1),
    rules: Array.isArray(seed.rules)
      ? seed.rules.map((r) => ({
          ...r,
          enabled: Boolean(r.enabled ?? false),
          maxHoldMs: toNonNegativeInt(r.maxHoldMs ?? 0, 0),
          cooldownMs: toNonNegativeInt(r.cooldownMs ?? 0, 0),
          manualTiming: {
            maxHoldManual: Boolean(r.manualTiming?.maxHoldManual ?? false),
            cooldownManual: Boolean(r.manualTiming?.cooldownManual ?? false),
          },
          loop: {
            enabled: Boolean(r.loop?.enabled ?? false),
            maxLoops: toNonNegativeInt(r.loop?.maxLoops ?? 0, 0),
          },
        }))
      : [],
    fallbackQueue: Array.isArray(seed.fallbackQueue) ? [...seed.fallbackQueue] : [],
    decisions: Array.isArray(seed.decisions) ? [...seed.decisions] : [],
    updatedAtMs: toNonNegativeInt(seed.updatedAtMs ?? Date.now(), Date.now()),
  };

  const listeners = new Set();

  function persist() {
    if (autoPersist && storage && typeof storage.save === "function") {
      storage.save(state);
    }
  }

  function notify() {
    const snap = getState();
    for (const fn of listeners) {
      fn(snap);
    }
    return snap;
  }

  function commit(mutator, nowMs = Date.now()) {
    state = {
      ...mutator(state),
      updatedAtMs: toNonNegativeInt(nowMs, Date.now()),
    };
    persist();
    return notify();
  }

  function getState() {
    return {
      paused: state.paused,
      maxTokenSlots: state.maxTokenSlots,
      rules: state.rules.map((r) => ({
        ...r,
        manualTiming: { ...r.manualTiming },
        loop: { ...r.loop },
      })),
      fallbackQueue: state.fallbackQueue.map((item) => ({ ...item })),
      decisions: state.decisions.map((d) => ({ ...d })),
      updatedAtMs: state.updatedAtMs,
    };
  }

  function setGlobalPaused(paused, nowMs = Date.now()) {
    return commit((cur) => ({ ...cur, paused: Boolean(paused) }), nowMs);
  }

  function setMaxTokenSlots(slots, nowMs = Date.now()) {
    const nextSlots = toNonNegativeInt(slots, state.maxTokenSlots);
    return commit((cur) => ({ ...cur, maxTokenSlots: nextSlots }), nowMs);
  }

  function setRuleEnabled(ruleId, enabled, nowMs = Date.now()) {
    return commit(
      (cur) => ({
        ...cur,
        rules: cur.rules.map((r) =>
          r.id === ruleId ? { ...r, enabled: Boolean(enabled) } : r,
        ),
      }),
      nowMs,
    );
  }

  function setRuleLoop(ruleId, { enabled, maxLoops } = {}, nowMs = Date.now()) {
    return commit(
      (cur) => ({
        ...cur,
        rules: cur.rules.map((r) => {
          if (r.id !== ruleId) return r;
          return {
            ...r,
            loop: {
              enabled: enabled !== undefined ? Boolean(enabled) : r.loop.enabled,
              maxLoops:
                maxLoops !== undefined ? toNonNegativeInt(maxLoops, r.loop.maxLoops) : r.loop.maxLoops,
            },
          };
        }),
      }),
      nowMs,
    );
  }

  function setRuleManualTiming(
    ruleId,
    { maxHoldManual, maxHoldMs, cooldownManual, cooldownMs } = {},
    nowMs = Date.now(),
  ) {
    return commit(
      (cur) => ({
        ...cur,
        rules: cur.rules.map((r) => {
          if (r.id !== ruleId) return r;
          return {
            ...r,
            maxHoldMs:
              maxHoldMs !== undefined ? toNonNegativeInt(maxHoldMs, r.maxHoldMs) : r.maxHoldMs,
            cooldownMs:
              cooldownMs !== undefined ? toNonNegativeInt(cooldownMs, r.cooldownMs) : r.cooldownMs,
            manualTiming: {
              maxHoldManual:
                maxHoldManual !== undefined
                  ? Boolean(maxHoldManual)
                  : r.manualTiming.maxHoldManual,
              cooldownManual:
                cooldownManual !== undefined
                  ? Boolean(cooldownManual)
                  : r.manualTiming.cooldownManual,
            },
          };
        }),
      }),
      nowMs,
    );
  }

  function enqueueFallbackItem(item, nowMs = Date.now()) {
    if (!item || !item.id) return getState();
    return commit((cur) => {
      if (cur.fallbackQueue.some((existing) => existing.id === item.id)) {
        return cur;
      }
      return {
        ...cur,
        fallbackQueue: [...cur.fallbackQueue, { ...item, queuedAtMs: toNonNegativeInt(nowMs, Date.now()) }],
      };
    }, nowMs);
  }

  function approveFallbackItem(itemId, note = "", nowMs = Date.now()) {
    return commit((cur) => {
      const target = cur.fallbackQueue.find((i) => i.id === itemId);
      if (!target) return cur;
      return {
        ...cur,
        fallbackQueue: cur.fallbackQueue.filter((i) => i.id !== itemId),
        decisions: [
          ...cur.decisions,
          {
            id: `dec-${itemId}-${toNonNegativeInt(nowMs, Date.now())}`,
            itemId,
            action: "APPROVED",
            note,
            atMs: toNonNegativeInt(nowMs, Date.now()),
          },
        ],
      };
    }, nowMs);
  }

  function rejectFallbackItem(itemId, reason = "USER_REJECTED", nowMs = Date.now()) {
    return commit((cur) => {
      const target = cur.fallbackQueue.find((i) => i.id === itemId);
      if (!target) return cur;
      return {
        ...cur,
        fallbackQueue: cur.fallbackQueue.filter((i) => i.id !== itemId),
        decisions: [
          ...cur.decisions,
          {
            id: `dec-${itemId}-${toNonNegativeInt(nowMs, Date.now())}`,
            itemId,
            action: "REJECTED",
            reason,
            atMs: toNonNegativeInt(nowMs, Date.now()),
          },
        ],
      };
    }, nowMs);
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    getState,
    setGlobalPaused,
    setMaxTokenSlots,
    setRuleEnabled,
    setRuleLoop,
    setRuleManualTiming,
    enqueueFallbackItem,
    approveFallbackItem,
    rejectFallbackItem,
    subscribe,
    persist,
  };
}
