export function createLiveTradesScreenModel({
  trades = [],
  receipts = [],
  fallbackQueue = [],
  topUpSlice = null,
  bridgeStatus = "LIVE",
  paused = false,
  nowMs = Date.now(),
} = {}) {
  const now = Number(nowMs);

  const normalizedTrades = (Array.isArray(trades) ? trades : []).map((trade) => {
    const openedAtMs =
      trade.openedAtMs !== null && trade.openedAtMs !== undefined
        ? Number(trade.openedAtMs)
        : null;
    const holdElapsedMs =
      openedAtMs !== null ? Math.max(0, now - openedAtMs) : 0;
    const maxHoldMs =
      trade.maxHoldMs !== null && trade.maxHoldMs !== undefined
        ? Math.max(0, Number(trade.maxHoldMs))
        : 0;
    const holdRemainingMs =
      openedAtMs !== null && maxHoldMs > 0
        ? Math.max(0, maxHoldMs - holdElapsedMs)
        : null;

    return {
      id: trade.id,
      walletId: trade.walletId || null,
      chainId: trade.chainId ?? null,
      symbol: trade.symbol || trade.tokenAddress || "UNKNOWN",
      side: trade.side || "TRADE",
      status: trade.status || "ACTIVE",
      amountRaw: trade.amountRaw ?? "0",
      pnlText: trade.pnlText ?? null,
      holdElapsedMs,
      holdRemainingMs,
      isHoldExpiringSoon: holdRemainingMs !== null && holdRemainingMs <= 5_000,
    };
  });

  const activeTrades = normalizedTrades.filter((t) =>
    ["ACTIVE", "OPEN", "PENDING", "SETTLING"].includes(String(t.status).toUpperCase()),
  );

  const slotsUsed = Array.isArray(topUpSlice?.lastPlan?.selected)
    ? topUpSlice.lastPlan.selected.length
    : 0;
  const maxTokenSlots = Number(topUpSlice?.maxTokenSlots ?? 0);

  return {
    updatedAtMs: now,
    bridgeStatus,
    paused: Boolean(paused),
    summary: {
      activeTradeCount: activeTrades.length,
      totalTradeCount: normalizedTrades.length,
      fallbackCount: Array.isArray(fallbackQueue) ? fallbackQueue.length : 0,
      receiptCount: Array.isArray(receipts) ? receipts.length : 0,
      slotsUsed,
      maxTokenSlots,
      slotUtilizationRatio: maxTokenSlots > 0 ? slotsUsed / maxTokenSlots : 0,
    },
    activeTrades,
    trades: normalizedTrades,
    fallbackQueue: Array.isArray(fallbackQueue) ? fallbackQueue : [],
    receipts: Array.isArray(receipts) ? receipts.slice(0, 20) : [],
    topUpSlice: topUpSlice || {
      maxTokenSlots: 0,
      rules: [],
      lastPlan: { selected: [], queuedOrSkipped: [], totalQualifying: 0 },
    },
  };
}
