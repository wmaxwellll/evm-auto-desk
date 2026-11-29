export function calcMaxAllocationWei(balanceWei, maxSlotFraction = 0.08) {
  const bps = BigInt(Math.round(maxSlotFraction * 10000));
  return (balanceWei * bps) / 10000n;
}

export function evaluatePosition(entryPrice, currentPrice, peakPrice, risk) {
  if (!entryPrice || entryPrice <= 0) return { action: "HOLD", reason: "No entry" };
  const pnlPct = (currentPrice - entryPrice) / entryPrice;
  if (pnlPct <= risk.stopLossPct) {
    return { action: "EXIT", reason: "Hard stop-loss hit", pnlPct };
  }
  const drawFromPeak = peakPrice > 0 ? (peakPrice - currentPrice) / peakPrice : 0;
  const peakGainPct = peakPrice > 0 ? (peakPrice - entryPrice) / entryPrice : 0;
  if (peakGainPct >= risk.trailingTakeProfitPct && drawFromPeak >= 0.03) {
    return { action: "EXIT", reason: "Trailing take-profit triggered", pnlPct };
  }
  return { action: "HOLD", reason: "Within risk bounds", pnlPct };
}
