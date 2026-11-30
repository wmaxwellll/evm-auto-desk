function num(val, fallback = NaN) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function dropPct(referencePrice, currentPrice) {
  if (!(referencePrice > 0) || !(currentPrice >= 0)) return NaN;
  return ((referencePrice - currentPrice) / referencePrice) * 100;
}

export function evaluateTrigger(ruleOrSpec, telemetry = {}) {
  const spec = ruleOrSpec?.triggerSpec ?? ruleOrSpec ?? {};
  const kind = String(spec.kind ?? "allocation_drift").trim();
  const threshold = num(spec.thresholdValue, NaN);
  const nowUnix = num(telemetry.nowUnix, Math.floor(Date.now() / 1000));

  if (kind === "price_drop_pct") {
    const refPrice = num(
      telemetry.referencePrice ??
        telemetry.anchorPrice ??
        telemetry.startPrice ??
        spec.referencePrice,
      NaN
    );
    const curPrice = num(
      telemetry.currentPrice ?? telemetry.price,
      NaN
    );
    const pctDrop = dropPct(refPrice, curPrice);
    const met = Number.isFinite(pctDrop) && Number.isFinite(threshold)
      ? pctDrop >= threshold
      : false;

    return {
      triggerMet: met,
      kind,
      observed: Number.isFinite(pctDrop) ? Number(pctDrop.toFixed(4)) : null,
      threshold: Number.isFinite(threshold) ? threshold : null,
      detail: Number.isFinite(pctDrop)
        ? `drop=${pctDrop.toFixed(2)}% vs threshold=${threshold}% (ref=${refPrice}, cur=${curPrice})`
        : "missing_or_invalid_price_telemetry"
    };
  }

  if (kind === "trailing_stop_loss") {
    const peakPrice = num(
      telemetry.peakPrice ??
        telemetry.highWatermarkPrice ??
        telemetry.currentPrice ??
        telemetry.price,
      NaN
    );
    const curPrice = num(
      telemetry.currentPrice ?? telemetry.price,
      NaN
    );
    const trailPct = Number.isFinite(threshold)
      ? threshold
      : num(spec.trailPct ?? spec.trailingPct, NaN);
    const drawdownFromPeakPct = dropPct(peakPrice, curPrice);
    const stopPrice =
      Number.isFinite(peakPrice) && Number.isFinite(trailPct)
        ? peakPrice * (1 - trailPct / 100)
        : NaN;
    const met =
      Number.isFinite(drawdownFromPeakPct) && Number.isFinite(trailPct)
        ? drawdownFromPeakPct >= trailPct
        : false;

    return {
      triggerMet: met,
      kind,
      observed: Number.isFinite(drawdownFromPeakPct)
        ? Number(drawdownFromPeakPct.toFixed(4))
        : null,
      threshold: Number.isFinite(trailPct) ? trailPct : null,
      stopPrice: Number.isFinite(stopPrice) ? Number(stopPrice.toFixed(6)) : null,
      detail: Number.isFinite(drawdownFromPeakPct)
        ? `drawdown=${drawdownFromPeakPct.toFixed(2)}% vs trail=${trailPct}% (peak=${peakPrice}, stop=${Number.isFinite(stopPrice) ? stopPrice.toFixed(6) : "n/a"}, cur=${curPrice})`
        : "missing_or_invalid_trailing_telemetry"
    };
  }

  if (kind === "inactivity_deadman") {
    const lastActiveUnix = num(
      telemetry.lastActiveUnix ??
        telemetry.lastActivityUnix ??
        spec.lastActiveUnix,
      NaN
    );
    const maxIdleSeconds = Number.isFinite(threshold)
      ? threshold
      : num(spec.maxIdleSeconds ?? spec.idleSeconds, NaN);
    const idleSeconds = Number.isFinite(lastActiveUnix)
      ? Math.max(0, nowUnix - lastActiveUnix)
      : NaN;
    const met =
      Number.isFinite(idleSeconds) && Number.isFinite(maxIdleSeconds)
        ? idleSeconds >= maxIdleSeconds
        : false;

    return {
      triggerMet: met,
      kind,
      observed: Number.isFinite(idleSeconds) ? idleSeconds : null,
      threshold: Number.isFinite(maxIdleSeconds) ? maxIdleSeconds : null,
      detail: Number.isFinite(idleSeconds)
        ? `idle=${idleSeconds}s vs maxIdle=${maxIdleSeconds}s (lastActive=${lastActiveUnix}, now=${nowUnix})`
        : "missing_or_invalid_activity_timestamp"
    };
  }

  if (kind === "protocol_exploit_flag") {
    const flagged = Boolean(
      telemetry.exploitFlagged ?? telemetry.protocolFlagged ?? telemetry.triggerMet
    );
    return {
      triggerMet: flagged,
      kind,
      observed: flagged,
      threshold: true,
      detail: flagged ? "protocol_exploit_flagged" : "no_exploit_flag"
    };
  }

  if (kind === "allocation_drift") {
    const driftBps = num(
      telemetry.driftBps ?? telemetry.observedBps,
      NaN
    );
    const driftThresholdBps = Number.isFinite(threshold)
      ? threshold
      : num(ruleOrSpec?.trigger?.driftThresholdBps, NaN);
    const met =
      Number.isFinite(driftBps) && Number.isFinite(driftThresholdBps)
        ? Math.abs(driftBps) >= driftThresholdBps
        : false;

    return {
      triggerMet: met,
      kind,
      observed: Number.isFinite(driftBps) ? driftBps : null,
      threshold: Number.isFinite(driftThresholdBps) ? driftThresholdBps : null,
      detail: Number.isFinite(driftBps)
        ? `drift=${driftBps}bps vs threshold=${driftThresholdBps}bps`
        : "missing_or_invalid_drift_telemetry"
    };
  }

  return {
    triggerMet: Boolean(telemetry.triggerMet),
    kind,
    observed: telemetry.observed ?? null,
    threshold: Number.isFinite(threshold) ? threshold : null,
    detail: `unhandled_trigger_kind:${kind}`
  };
}
