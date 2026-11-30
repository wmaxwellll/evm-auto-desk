export function createExecutionReceiptLedger({
  maxEntries = 200,
  nowFn = () => Date.now(),
  onReceipt = null,
} = {}) {
  const limit = Math.max(1, Number(maxEntries || 200));
  const listeners = new Set();
  if (typeof onReceipt === "function") {
    listeners.add(onReceipt);
  }

  let receipts = [];
  let seq = 0;

  function notify(entry) {
    for (const fn of listeners) {
      fn({ ...entry });
    }
  }

  function record({
    id = null,
    idempotencyKey = null,
    ruleId = null,
    chainId = null,
    outcome = "RECORDED",
    mode = "UNATTENDED",
    txHash = null,
    detail = "",
    metadata = null,
    recordedAtMs = null,
  } = {}) {
    const timestampMs = Number(recordedAtMs ?? nowFn());
    const key = idempotencyKey ? String(idempotencyKey) : null;

    if (key) {
      const existingIndex = receipts.findIndex((item) => item.idempotencyKey === key);
      if (existingIndex !== -1) {
        const prev = receipts[existingIndex];
        const updated = {
          ...prev,
          outcome,
          mode,
          txHash: txHash ?? prev.txHash,
          detail: detail || prev.detail,
          metadata: metadata ? { ...(prev.metadata || {}), ...metadata } : prev.metadata,
          updatedAtMs: timestampMs,
          revisionCount: Number(prev.revisionCount || 1) + 1,
        };
        receipts.splice(existingIndex, 1);
        receipts.unshift(updated);
        if (receipts.length > limit) {
          receipts = receipts.slice(0, limit);
        }
        notify(updated);
        return { ...updated };
      }
    }

    seq += 1;
    const entry = {
      id: id || `rcpt-${seq}-${timestampMs}`,
      idempotencyKey: key,
      ruleId: ruleId ? String(ruleId) : null,
      chainId: chainId !== null && chainId !== undefined ? Number(chainId) : null,
      outcome: String(outcome),
      mode: String(mode),
      txHash: txHash ? String(txHash) : null,
      detail: String(detail || ""),
      metadata: metadata ? { ...metadata } : null,
      recordedAtMs: timestampMs,
      updatedAtMs: timestampMs,
      revisionCount: 1,
    };

    receipts.unshift(entry);
    if (receipts.length > limit) {
      receipts = receipts.slice(0, limit);
    }

    notify(entry);
    return { ...entry };
  }

  function list({ outcome = null, ruleId = null, limit: maxReturn = null } = {}) {
    let items = receipts.map((item) => ({ ...item }));
    if (outcome) {
      items = items.filter((item) => item.outcome === outcome);
    }
    if (ruleId) {
      items = items.filter((item) => item.ruleId === String(ruleId));
    }
    if (typeof maxReturn === "number" && maxReturn >= 0) {
      items = items.slice(0, maxReturn);
    }
    return items;
  }

  function getByIdempotencyKey(idempotencyKey) {
    if (!idempotencyKey) return null;
    const found = receipts.find((item) => item.idempotencyKey === String(idempotencyKey));
    return found ? { ...found } : null;
  }

  function getSummary() {
    const byOutcome = {};
    for (const item of receipts) {
      byOutcome[item.outcome] = (byOutcome[item.outcome] || 0) + 1;
    }
    return {
      total: receipts.length,
      maxEntries: limit,
      byOutcome,
      latest: receipts[0] ? { ...receipts[0] } : null,
    };
  }

  function clear() {
    receipts = [];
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

  return {
    record,
    list,
    getByIdempotencyKey,
    getSummary,
    clear,
    subscribe,
  };
}
