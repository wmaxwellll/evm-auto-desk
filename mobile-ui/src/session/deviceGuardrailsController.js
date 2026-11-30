export function createDeviceGuardrailsController({
  minBatteryPct = 15,
  lowBatteryIntervalMultiplier = 2,
  pauseOnOffline = true,
  pauseOnCellular = false,
  cellularIntervalMultiplier = 1.5,
  maxConsecutiveErrors = 3,
  onGuardrailChange = null,
} = {}) {
  let telemetry = {
    batteryPct: null,
    charging: false,
    network: "unknown",
    consecutiveErrors: 0,
    updatedAtMs: null,
  };

  let decision = {
    allowUnattended: true,
    shouldPause: false,
    intervalMultiplier: 1,
    reasons: [],
    summary: "Healthy",
  };

  const listeners = new Set();
  if (typeof onGuardrailChange === "function") {
    listeners.add(onGuardrailChange);
  }

  function recomputeDecision() {
    const reasons = [];
    let shouldPause = false;
    let multiplier = 1;

    if (pauseOnOffline && telemetry.network === "offline") {
      shouldPause = true;
      reasons.push("NETWORK_OFFLINE");
    }

    if (pauseOnCellular && telemetry.network === "cellular") {
      shouldPause = true;
      reasons.push("CELLULAR_RESTRICTED");
    } else if (telemetry.network === "cellular") {
      multiplier = Math.max(multiplier, Number(cellularIntervalMultiplier || 1));
      reasons.push("CELLULAR_THROTTLED");
    }

    if (
      typeof telemetry.batteryPct === "number" &&
      !telemetry.charging &&
      telemetry.batteryPct <= Number(minBatteryPct)
    ) {
      shouldPause = true;
      reasons.push("LOW_BATTERY");
    } else if (
      typeof telemetry.batteryPct === "number" &&
      !telemetry.charging &&
      telemetry.batteryPct <= Number(minBatteryPct) + 10
    ) {
      multiplier = Math.max(multiplier, Number(lowBatteryIntervalMultiplier || 1));
      reasons.push("BATTERY_CONSERVATION");
    }

    if (Number(telemetry.consecutiveErrors || 0) >= Number(maxConsecutiveErrors)) {
      shouldPause = true;
      reasons.push("ERROR_CIRCUIT_BREAKER");
    }

    const allowUnattended = !shouldPause;
    const summary = shouldPause
      ? `Paused by guardrail (${reasons.join(", ")})`
      : reasons.length > 0
        ? `Throttled (${reasons.join(", ")})`
        : "Healthy";

    decision = {
      allowUnattended,
      shouldPause,
      intervalMultiplier: multiplier,
      reasons,
      summary,
    };

    for (const fn of listeners) {
      fn({ ...decision, reasons: [...decision.reasons] });
    }
    return { ...decision, reasons: [...decision.reasons] };
  }

  function updateTelemetry(next = {}, nowMs = Date.now()) {
    telemetry = {
      ...telemetry,
      ...next,
      updatedAtMs: nowMs,
    };
    return recomputeDecision();
  }

  function recordTickOutcome({ ok = true } = {}) {
    telemetry = {
      ...telemetry,
      consecutiveErrors: ok ? 0 : Number(telemetry.consecutiveErrors || 0) + 1,
    };
    return recomputeDecision();
  }

  function getDecision() {
    return { ...decision, reasons: [...decision.reasons] };
  }

  function getTelemetry() {
    return { ...telemetry };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    updateTelemetry,
    recordTickOutcome,
    getDecision,
    getTelemetry,
    subscribe,
  };
}
