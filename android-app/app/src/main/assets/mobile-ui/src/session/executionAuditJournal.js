export function createAuditEntry({
  eventType,
  stage = null,
  allowed = null,
  reason = null,
  ruleId = null,
  chainId = null,
  txRef = null,
  metadata = {},
  nowMs = Date.now(),
}) {
  return {
    id: `aud_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(nowMs).toISOString(),
    nowMs,
    eventType,
    stage,
    allowed,
    reason,
    ruleId,
    chainId: chainId != null ? Number(chainId) : null,
    txRef: txRef ?? null,
    metadata,
  };
}

export function appendAuditEntry(entries = [], entry) {
  const list = Array.isArray(entries) ? entries : [];
  if (!entry || typeof entry !== "object") return list;
  return [...list, entry];
}

export function buildAuditSummary(entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  let blockedCount = 0;
  let allowedCount = 0;
  let dispatchedCount = 0;
  let unwindCount = 0;

  for (const item of list) {
    if (item?.allowed === false || String(item?.eventType || "").includes("blocked")) {
      blockedCount += 1;
    } else if (item?.allowed === true) {
      allowedCount += 1;
    }
    if (item?.txRef || String(item?.eventType || "").includes("dispatched")) {
      dispatchedCount += 1;
    }
    if (String(item?.eventType || "").includes("unwind")) {
      unwindCount += 1;
    }
  }

  return {
    total: list.length,
    allowedCount,
    blockedCount,
    dispatchedCount,
    unwindCount,
    lastEventAt: list.length > 0 ? list[list.length - 1].timestamp : null,
  };
}

export function pruneAuditJournal(
  entries = [],
  { maxEntries = 500, maxAgeMs = null, nowMs = Date.now() } = {}
) {
  const list = Array.isArray(entries) ? [...entries] : [];
  const ageCutoffMs =
    maxAgeMs != null && Number.isFinite(Number(maxAgeMs)) && Number(maxAgeMs) >= 0
      ? Number(nowMs) - Number(maxAgeMs)
      : null;

  const filtered = ageCutoffMs === null
    ? list
    : list.filter((entry) => {
        const ts =
          entry?.timestampMs ??
          entry?.nowMs ??
          (entry?.timestamp ? Date.parse(entry.timestamp) : null);
        return ts === null || !Number.isFinite(ts) || ts >= ageCutoffMs;
      });

  const limit = Number.isFinite(Number(maxEntries)) && Number(maxEntries) >= 0
    ? Math.floor(Number(maxEntries))
    : filtered.length;

  return limit === 0 ? [] : filtered.slice(-limit);
}

export function serializeAuditJournal(
  entries = [],
  { maxEntries = 500, maxAgeMs = null, nowMs = Date.now() } = {}
) {
  const pruned = pruneAuditJournal(entries, { maxEntries, maxAgeMs, nowMs });
  return JSON.stringify({
    version: 1,
    savedAtMs: Number(nowMs),
    count: pruned.length,
    entries: pruned,
  });
}

export function hydrateAuditJournal(
  rawSerialized,
  { maxEntries = 500, maxAgeMs = null, nowMs = Date.now() } = {}
) {
  if (!rawSerialized) return [];
  let parsed = rawSerialized;
  if (typeof rawSerialized === "string") {
    try {
      parsed = JSON.parse(rawSerialized);
    } catch {
      return [];
    }
  }
  const rawEntries = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.entries)
      ? parsed.entries
      : [];
  const validEntries = rawEntries.filter((e) => e && typeof e === "object");
  return pruneAuditJournal(validEntries, { maxEntries, maxAgeMs, nowMs });
}
