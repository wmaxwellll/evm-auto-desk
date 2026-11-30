export function evaluateTrigger(rule, telemetry = {}, trackerState = {}) {
  const type = rule?.trigger?.type;
  const params = rule?.trigger?.params ?? {};

  if (type === "PRICE_DROP_PCT") {
    const refPrice = Number(telemetry.referencePrice ?? params.referencePrice);
    const curPrice = Number(telemetry.currentPrice ?? params.currentPrice);
    const thresholdPct = Number(params.thresholdPct ?? 6);
    if (!refPrice || refPrice <= 0) {
      return { matched: false, reason: "invalid_reference_price", nextTracker: trackerState };
    }
    const dropPct = ((refPrice - curPrice) / refPrice) * 100;
    return {
      matched: dropPct >= thresholdPct,
      reason: `drop_${dropPct.toFixed(2)}pct_vs_${thresholdPct}pct`,
      metrics: { dropPct, thresholdPct, refPrice, curPrice },
      nextTracker: trackerState,
    };
  }

  if (type === "GAS_CEILING") {
    const curGas = Number(telemetry.gasGwei ?? params.currentGasGwei);
    const ceiling = Number(params.maxGasGwei ?? 5);
    return {
      matched: Number.isFinite(curGas) && curGas <= ceiling,
      reason: `gas_${curGas}_vs_ceiling_${ceiling}`,
      metrics: { curGas, ceiling },
      nextTracker: trackerState,
    };
  }

  if (type === "TRAILING_STOP") {
    const curPrice = Number(telemetry.currentPrice ?? params.currentPrice);
    const trailPct = Number(params.trailPct ?? 4);
    const prevPeak = Number(trackerState.peakPrice ?? params.peakPrice ?? curPrice);
    const nextPeak = Math.max(prevPeak, curPrice);
    const drawdownPct = nextPeak > 0 ? ((nextPeak - curPrice) / nextPeak) * 100 : 0;
    return {
      matched: drawdownPct >= trailPct,
      reason: `drawdown_${drawdownPct.toFixed(2)}pct_from_peak_${nextPeak}_vs_${trailPct}pct`,
      metrics: { drawdownPct, trailPct, peakPrice: nextPeak, curPrice },
      nextTracker: { ...trackerState, peakPrice: nextPeak },
    };
  }

  if (type === "DEAD_MANS_SWITCH") {
    const idleDays = Number(telemetry.idleDays ?? params.idleDays ?? 0);
    const maxIdleDays = Number(params.maxIdleDays ?? 90);
    const enabled = Boolean(params.enabled ?? true);
    return {
      matched: enabled && idleDays >= maxIdleDays,
      reason: `idle_${idleDays}d_vs_${maxIdleDays}d`,
      metrics: { idleDays, maxIdleDays, enabled },
      nextTracker: trackerState,
    };
  }

  if (type === "AUTO_REVOKE_EXPLOIT") {
    const flagged = new Set(
      (telemetry.flaggedTargets ?? params.flaggedTargets ?? []).map((a) => String(a).toLowerCase())
    );
    const spender = String(params.spender ?? "").toLowerCase();
    const hit = Boolean(spender && flagged.has(spender));
    return {
      matched: hit,
      reason: hit ? `exploit_flag_matched_${spender}` : "no_exploit_flag",
      metrics: { spender, flaggedCount: flagged.size },
      nextTracker: trackerState,
    };
  }

  return { matched: false, reason: `unsupported_trigger_${type}`, nextTracker: trackerState };
}

export function isTelemetryFresh(observedAtMs, maxAgeMs = 15000, nowMs = Date.now()) {
  if (!Number.isFinite(Number(observedAtMs))) return false;
  return nowMs - Number(observedAtMs) <= Number(maxAgeMs);
}

export async function callWithRpcFailover(rpcUrls = [], rpcRequestFn, { timeoutMs = 4000 } = {}) {
  const urls = Array.isArray(rpcUrls) ? rpcUrls.filter(Boolean) : [];
  if (urls.length === 0 || typeof rpcRequestFn !== "function") {
    return { ok: false, url: null, result: null, error: "no_rpc_endpoints_configured" };
  }
  const errors = [];
  for (const url of urls) {
    try {
      const result = await Promise.race([
        rpcRequestFn(url),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`rpc_timeout_${timeoutMs}ms`)), timeoutMs)
        ),
      ]);
      return { ok: true, url, result, error: null };
    } catch (err) {
      errors.push(`${url}:${err?.message || "rpc_error"}`);
    }
  }
  return {
    ok: false,
    url: null,
    result: null,
    error: errors.join(" | ") || "all_rpc_endpoints_failed",
  };
}
