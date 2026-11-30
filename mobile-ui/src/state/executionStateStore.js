export const EXECUTION_STATE_STORAGE_KEY = "evm_auto_desk.execution_state.v1";

function createMemoryStorage() {
  const map = new Map();
  return {
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, String(value));
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

export const defaultMemoryStorage = createMemoryStorage();

export function normalizeHighWaterMarks(marks = {}) {
  if (!marks || typeof marks !== "object" || Array.isArray(marks)) {
    return {};
  }
  const out = {};
  for (const [key, val] of Object.entries(marks)) {
    if (!key) continue;
    if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = { price: val, updatedAtMs: 0 };
    } else if (val && typeof val === "object") {
      const price = Number(val.price ?? val.highWaterMark ?? val.hwm);
      if (Number.isFinite(price)) {
        out[key] = {
          price,
          updatedAtMs: Number(val.updatedAtMs ?? val.timestampMs ?? 0) || 0,
        };
      }
    }
  }
  return out;
}

export function updateHighWaterMark(
  marks = {},
  key,
  candidatePrice,
  { nowMs = Date.now(), reset = false } = {}
) {
  const currentMap = normalizeHighWaterMarks(marks);
  if (!key || typeof key !== "string") {
    return currentMap;
  }
  const price = Number(candidatePrice);
  if (!Number.isFinite(price)) {
    return currentMap;
  }

  const prev = currentMap[key]?.price;
  const nextPrice =
    reset || prev === undefined || !Number.isFinite(prev)
      ? price
      : Math.max(prev, price);

  return {
    ...currentMap,
    [key]: {
      price: nextPrice,
      updatedAtMs: Number(nowMs) || 0,
    },
  };
}

export function pruneWorkflowRuns(
  runs = [],
  { maxRuns = 100, terminalStatuses = ["completed", "rolled_back", "cancelled"] } = {}
) {
  const list = Array.isArray(runs) ? runs.filter((r) => r && typeof r === "object") : [];
  const limit = Math.max(1, Math.floor(Number(maxRuns) || 100));
  if (list.length <= limit) {
    return list;
  }

  const terminalSet = new Set(Array.isArray(terminalStatuses) ? terminalStatuses : []);
  const active = [];
  const terminal = [];

  for (const r of list) {
    if (terminalSet.has(r.status)) terminal.push(r);
    else active.push(r);
  }

  const keepTerminalCount = Math.max(0, limit - active.length);
  const keptTerminal = keepTerminalCount === 0 ? [] : terminal.slice(-keepTerminalCount);
  return [...active, ...keptTerminal];
}

export function upsertWorkflowRun(runs = [], run = {}, { maxRuns = 100 } = {}) {
  if (!run || typeof run !== "object" || !run.runId) {
    return pruneWorkflowRuns(runs, { maxRuns });
  }
  const list = Array.isArray(runs) ? runs.filter((r) => r && typeof r === "object") : [];
  const idx = list.findIndex((r) => r.runId === run.runId);
  const next = idx >= 0
    ? list.map((item, i) => (i === idx ? { ...item, ...run } : item))
    : [...list, { ...run }];
  return pruneWorkflowRuns(next, { maxRuns });
}

export function serializeExecutionState({
  runs = [],
  highWaterMarks = {},
  maxRuns = 100,
  nowMs = Date.now(),
} = {}) {
  const prunedRuns = pruneWorkflowRuns(runs, { maxRuns });
  const normalizedMarks = normalizeHighWaterMarks(highWaterMarks);
  return JSON.stringify({
    version: 1,
    savedAtMs: Number(nowMs) || 0,
    runs: prunedRuns,
    highWaterMarks: normalizedMarks,
  });
}

export function hydrateExecutionState(rawSerialized, { maxRuns = 100 } = {}) {
  const fallback = {
    version: 1,
    savedAtMs: 0,
    runs: [],
    highWaterMarks: {},
  };
  if (!rawSerialized) return fallback;

  let parsed = rawSerialized;
  if (typeof rawSerialized === "string") {
    try {
      parsed = JSON.parse(rawSerialized);
    } catch {
      return fallback;
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return fallback;
  }

  return {
    version: Number(parsed.version ?? 1) || 1,
    savedAtMs: Number(parsed.savedAtMs ?? 0) || 0,
    runs: pruneWorkflowRuns(parsed.runs, { maxRuns }),
    highWaterMarks: normalizeHighWaterMarks(parsed.highWaterMarks),
  };
}

export async function saveExecutionStateToStorage(
  storage = defaultMemoryStorage,
  { runs = [], highWaterMarks = {}, maxRuns = 100, nowMs = Date.now(), storageKey = EXECUTION_STATE_STORAGE_KEY } = {}
) {
  const adapter = storage || defaultMemoryStorage;
  if (typeof adapter?.setItem !== "function") {
    throw new Error("Storage adapter must implement setItem(key, value)");
  }
  const payload = serializeExecutionState({ runs, highWaterMarks, maxRuns, nowMs });
  await adapter.setItem(storageKey, payload);
  return { ok: true, storageKey, serialized: payload };
}

export async function loadExecutionStateFromStorage(
  storage = defaultMemoryStorage,
  { maxRuns = 100, storageKey = EXECUTION_STATE_STORAGE_KEY } = {}
) {
  const adapter = storage || defaultMemoryStorage;
  if (typeof adapter?.getItem !== "function") {
    return hydrateExecutionState(null, { maxRuns });
  }
  const raw = await adapter.getItem(storageKey);
  return hydrateExecutionState(raw, { maxRuns });
}
