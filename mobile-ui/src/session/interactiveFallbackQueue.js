export function createInteractiveFallbackQueue({
  onExecuteInteractive = null,
  onChange = null,
  nowFn = () => Date.now(),
} = {}) {
  const items = new Map();
  const listeners = new Set();
  if (typeof onChange === "function") {
    listeners.add(onChange);
  }

  function snapshotList() {
    return Array.from(items.values()).map((entry) => ({
      ...entry,
      reasons: Array.isArray(entry.reasons) ? [...entry.reasons] : [],
      rule: entry.rule ? { ...entry.rule } : null,
    }));
  }

  function notify() {
    const list = snapshotList();
    for (const fn of listeners) {
      fn(list);
    }
    return list;
  }

  function enqueue(item = {}) {
    const nowMs = Number(nowFn());
    const key =
      item.idempotencyKey ||
      item.id ||
      `fallback:${item.rule?.id || "rule"}:${nowMs}:${items.size + 1}`;

    if (items.has(key)) {
      return { ...items.get(key), deduplicated: true };
    }

    const record = {
      id: key,
      idempotencyKey: key,
      tickId: item.tickId || null,
      status: item.status || "PENDING_INTERACTIVE_APPROVAL",
      reasons: Array.isArray(item.reasons) ? [...item.reasons] : [],
      rule: item.rule ? { ...item.rule } : null,
      createdAtMs: Number(item.createdAtMs ?? nowMs),
      updatedAtMs: nowMs,
      expiresAtMs: item.expiresAtMs ?? null,
      resolution: null,
      error: null,
    };

    items.set(key, record);
    notify();
    return { ...record, deduplicated: false };
  }

  function listPending({ nowMs = Number(nowFn()) } = {}) {
    return snapshotList().filter((entry) => {
      if (entry.status !== "PENDING_INTERACTIVE_APPROVAL") return false;
      if (entry.expiresAtMs !== null && entry.expiresAtMs !== undefined && nowMs > Number(entry.expiresAtMs)) {
        return false;
      }
      return true;
    });
  }

  function expireStale({ nowMs = Number(nowFn()) } = {}) {
    let changed = 0;
    for (const [key, entry] of items.entries()) {
      if (
        entry.status === "PENDING_INTERACTIVE_APPROVAL" &&
        entry.expiresAtMs !== null &&
        entry.expiresAtMs !== undefined &&
        nowMs > Number(entry.expiresAtMs)
      ) {
        items.set(key, {
          ...entry,
          status: "EXPIRED",
          updatedAtMs: nowMs,
        });
        changed += 1;
      }
    }
    if (changed > 0) {
      notify();
    }
    return changed;
  }

  async function approve(idOrKey, { executor = onExecuteInteractive } = {}) {
    const nowMs = Number(nowFn());
    const existing = items.get(idOrKey);
    if (!existing) {
      return { ok: false, error: "FALLBACK_ITEM_NOT_FOUND" };
    }
    if (existing.status !== "PENDING_INTERACTIVE_APPROVAL") {
      return { ok: false, error: `INVALID_STATUS_${existing.status}`, item: { ...existing } };
    }
    if (existing.expiresAtMs !== null && existing.expiresAtMs !== undefined && nowMs > Number(existing.expiresAtMs)) {
      const expired = { ...existing, status: "EXPIRED", updatedAtMs: nowMs };
      items.set(idOrKey, expired);
      notify();
      return { ok: false, error: "FALLBACK_ITEM_EXPIRED", item: { ...expired } };
    }
    if (typeof executor !== "function") {
      return { ok: false, error: "NO_INTERACTIVE_EXECUTOR", item: { ...existing } };
    }

    try {
      const result = await executor(existing);
      const approved = {
        ...existing,
        status: "APPROVED_EXECUTED",
        updatedAtMs: nowMs,
        resolution: result ?? { approved: true },
        error: null,
      };
      items.set(idOrKey, approved);
      notify();
      return { ok: true, item: { ...approved }, result };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const failed = {
        ...existing,
        status: "APPROVAL_FAILED",
        updatedAtMs: nowMs,
        error: errMsg,
      };
      items.set(idOrKey, failed);
      notify();
      return { ok: false, error: errMsg, item: { ...failed } };
    }
  }

  function reject(idOrKey, reason = "USER_REJECTED") {
    const nowMs = Number(nowFn());
    const existing = items.get(idOrKey);
    if (!existing) {
      return { ok: false, error: "FALLBACK_ITEM_NOT_FOUND" };
    }
    if (existing.status !== "PENDING_INTERACTIVE_APPROVAL") {
      return { ok: false, error: `INVALID_STATUS_${existing.status}`, item: { ...existing } };
    }
    const rejected = {
      ...existing,
      status: "REJECTED",
      updatedAtMs: nowMs,
      resolution: { rejected: true, reason },
    };
    items.set(idOrKey, rejected);
    notify();
    return { ok: true, item: { ...rejected } };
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

  function getAll() {
    return snapshotList();
  }

  return {
    enqueue,
    listPending,
    expireStale,
    approve,
    reject,
    subscribe,
    getAll,
  };
}
