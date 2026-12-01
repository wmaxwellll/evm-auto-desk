import { evaluateRule } from "./ruleEvaluator.js";

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export function evaluateGasCeiling(rule = {}, telemetry = {}) {
  const params = rule?.trigger?.params || rule?.params || {};
  const maxGasGwei = toFiniteNumber(
    rule?.maxGasGwei ?? rule?.gasCeilingGwei ?? params?.maxGasGwei ?? params?.gasCeilingGwei
  );
  const currentGasGwei = toFiniteNumber(
    telemetry?.gasGwei ?? telemetry?.currentGasGwei ?? telemetry?.baseFeeGwei
  );

  if (maxGasGwei === null || maxGasGwei <= 0) {
    return { ok: true, blocked: false, reason: "no_gas_ceiling_configured", currentGasGwei, maxGasGwei };
  }

  if (currentGasGwei === null || currentGasGwei < 0) {
    return {
      ok: false,
      blocked: true,
      reason: "missing_or_invalid_gas_telemetry",
      currentGasGwei,
      maxGasGwei,
    };
  }

  if (currentGasGwei > maxGasGwei) {
    return {
      ok: false,
      blocked: true,
      reason: `gas_${currentGasGwei}_gwei_exceeds_ceiling_${maxGasGwei}_gwei`,
      currentGasGwei,
      maxGasGwei,
    };
  }

  return {
    ok: true,
    blocked: false,
    reason: `gas_${currentGasGwei}_gwei_within_ceiling_${maxGasGwei}_gwei`,
    currentGasGwei,
    maxGasGwei,
  };
}

export function evaluateBracketAndGasRule(rule = {}, telemetry = {}, nowMs = Date.now()) {
  const gasCheck = evaluateGasCeiling(rule, telemetry);
  if (gasCheck.blocked) {
    return {
      matched: false,
      blockedByGas: true,
      stage: "gas_ceiling",
      reason: gasCheck.reason,
      signal: null,
      gasCheck,
    };
  }

  const params = rule?.trigger?.params || rule?.params || {};
  const currentPrice = toFiniteNumber(telemetry?.price ?? telemetry?.currentPrice);
  const highWaterMark = toFiniteNumber(
    telemetry?.highWaterMark ?? telemetry?.peakPrice ?? params?.highWaterMark ?? params?.peakPrice
  );
  const trailPct = toFiniteNumber(params?.trailPct ?? params?.trailingStopPct);
  const takeProfitPrice = toFiniteNumber(params?.takeProfitPrice ?? params?.targetPrice);
  const stopLossPrice = toFiniteNumber(params?.stopLossPrice);

  if (currentPrice !== null && currentPrice > 0) {
    if (trailPct !== null && trailPct > 0 && highWaterMark !== null && highWaterMark > 0) {
      const effectivePeak = Math.max(highWaterMark, currentPrice);
      const drawdownPct = ((effectivePeak - currentPrice) / effectivePeak) * 100;
      if (drawdownPct >= trailPct) {
        return {
          matched: true,
          blockedByGas: false,
          stage: "trailing_stop",
          reason: `trailing_stop_drawdown_${drawdownPct.toFixed(2)}pct_gte_${trailPct}pct`,
          signal: "TRAILING_STOP_SELL",
          drawdownPct,
          highWaterMark: effectivePeak,
          gasCheck,
        };
      }
    }

    if (takeProfitPrice !== null && takeProfitPrice > 0 && currentPrice >= takeProfitPrice) {
      return {
        matched: true,
        blockedByGas: false,
        stage: "bracket_take_profit",
        reason: `price_${currentPrice}_gte_take_profit_${takeProfitPrice}`,
        signal: "TAKE_PROFIT",
        gasCheck,
      };
    }

    if (stopLossPrice !== null && stopLossPrice > 0 && currentPrice <= stopLossPrice) {
      return {
        matched: true,
        blockedByGas: false,
        stage: "bracket_stop_loss",
        reason: `price_${currentPrice}_lte_stop_loss_${stopLossPrice}`,
        signal: "STOP_LOSS",
        gasCheck,
      };
    }
  }

  const baseEval = evaluateRule(rule, telemetry, nowMs);
  return {
    matched: Boolean(baseEval?.matched),
    blockedByGas: false,
    stage: baseEval?.matched ? "rule_trigger" : "no_match",
    reason: baseEval?.reason || "bracket_or_rule_not_triggered",
    signal: baseEval?.signal ?? null,
    ruleResult: baseEval,
    gasCheck,
  };
}
