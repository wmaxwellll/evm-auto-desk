import { RULE_STATUS } from "./ruleSchema.js";

export function evaluateRule(rule, marketContext, nowMs = Date.now()) {
  if (!rule || rule.status !== RULE_STATUS.ACTIVE) {
    return { matched: false, reason: "Rule is not active" };
  }

  if (rule.sessionPolicy?.expiresAt) {
    const expiryMs = Date.parse(rule.sessionPolicy.expiresAt);
    if (!Number.isNaN(expiryMs) && nowMs > expiryMs) {
      return { matched: false, reason: "Session permission expired" };
    }
  }

  const triggerType = rule.trigger?.type;
  const triggerParams = rule.trigger?.params || {};

  // For non-gas-window triggers, enforce session maxGasGwei ceiling before firing.
  if (
    triggerType !== "GAS_CEILING" &&
    rule.sessionPolicy?.maxGasGwei != null &&
    marketContext?.gasGwei != null &&
    marketContext.gasGwei > rule.sessionPolicy.maxGasGwei
  ) {
    return {
      matched: false,
      reason: `Gas ${marketContext.gasGwei} gwei exceeds ceiling ${rule.sessionPolicy.maxGasGwei} gwei`,
    };
  }

  if (triggerType === "PRICE_DROP_PCT") {
    const { referencePrice, currentPrice, thresholdPct } = triggerParams;
    if (
      typeof referencePrice === "number" &&
      typeof currentPrice === "number" &&
      typeof thresholdPct === "number" &&
      referencePrice > 0
    ) {
      const dropPct = ((referencePrice - currentPrice) / referencePrice) * 100;
      if (dropPct >= thresholdPct) {
        return {
          matched: true,
          reason: `Price dropped ${dropPct.toFixed(2)}% (threshold ${thresholdPct}%)`,
        };
      }
      return {
        matched: false,
        reason: `Price drop ${dropPct.toFixed(2)}% below ${thresholdPct}% threshold`,
      };
    }
  }

  if (triggerType === "GAS_CEILING") {
    const maxAllowedGasGwei =
      typeof triggerParams.maxGasGwei === "number"
        ? triggerParams.maxGasGwei
        : rule.sessionPolicy?.maxGasGwei;
    const currentGasGwei =
      typeof marketContext?.gasGwei === "number"
        ? marketContext.gasGwei
        : triggerParams.currentGasGwei;

    if (typeof maxAllowedGasGwei === "number" && typeof currentGasGwei === "number") {
      if (currentGasGwei <= maxAllowedGasGwei) {
        return {
          matched: true,
          reason: `Gas ${currentGasGwei} gwei at or below ceiling ${maxAllowedGasGwei} gwei`,
        };
      }
      return {
        matched: false,
        reason: `Gas ${currentGasGwei} gwei above ceiling ${maxAllowedGasGwei} gwei`,
      };
    }
  }

  if (triggerType === "TRAILING_STOP") {
    const { peakPrice, currentPrice, trailPct } = triggerParams;
    if (
      typeof peakPrice === "number" &&
      typeof currentPrice === "number" &&
      typeof trailPct === "number" &&
      peakPrice > 0
    ) {
      const effectivePeak = Math.max(peakPrice, currentPrice);
      const drawdownFromPeakPct = ((effectivePeak - currentPrice) / effectivePeak) * 100;
      if (drawdownFromPeakPct >= trailPct) {
        return {
          matched: true,
          reason: `Trailing stop hit: ${drawdownFromPeakPct.toFixed(2)}% off peak $${effectivePeak} (trail ${trailPct}%)`,
        };
      }
      return {
        matched: false,
        reason: `Trailing stop at ${drawdownFromPeakPct.toFixed(2)}% off peak $${effectivePeak} (trail ${trailPct}%)`,
      };
    }
  }

  return { matched: false, reason: "Unsupported or incomplete trigger parameters" };
}

export function evaluateTrailingAndBracketRule(rule = {}, telemetry = {}) {
  const params = rule?.trigger?.params || rule?.params || {};
  const currentPrice = Number(telemetry?.price ?? telemetry?.currentPrice);
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { matched: false, reason: "missing_or_invalid_price", signal: null };
  }

  const trailPct = Number(params.trailPct);
  const peakPrice = Number(telemetry?.highWaterMark ?? telemetry?.peakPrice ?? currentPrice);
  if (Number.isFinite(trailPct) && trailPct > 0 && Number.isFinite(peakPrice) && peakPrice > 0) {
    const dropFromPeakPct = ((peakPrice - currentPrice) / peakPrice) * 100;
    if (dropFromPeakPct >= trailPct) {
      return {
        matched: true,
        reason: `trailing_stop_hit_${dropFromPeakPct.toFixed(2)}pct_vs_${trailPct}pct`,
        signal: "TRAILING_STOP_SELL",
      };
    }
  }

  const takeProfitPrice = Number(params.takeProfitPrice ?? params.targetPrice);
  const stopLossPrice = Number(params.stopLossPrice);

  if (Number.isFinite(takeProfitPrice) && takeProfitPrice > 0 && currentPrice >= takeProfitPrice) {
    return {
      matched: true,
      reason: `take_profit_hit_${currentPrice}_gte_${takeProfitPrice}`,
      signal: "TAKE_PROFIT",
    };
  }

  if (Number.isFinite(stopLossPrice) && stopLossPrice > 0 && currentPrice <= stopLossPrice) {
    return {
      matched: true,
      reason: `stop_loss_hit_${currentPrice}_lte_${stopLossPrice}`,
      signal: "STOP_LOSS",
    };
  }

  return { matched: false, reason: "bracket_bounds_not_breached", signal: null };
}
