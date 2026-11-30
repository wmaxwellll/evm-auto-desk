import test from "node:test";
import assert from "node:assert/strict";

import { createDeviceGuardrailsController } from "../../src/session/deviceGuardrailsController.js";

test("deviceGuardrailsController throttles on low/cellular and pauses on critical battery, offline, or circuit breaker", () => {
  const guardrails = createDeviceGuardrailsController({
    minBatteryPct: 15,
    maxConsecutiveErrors: 2,
  });

  assert.equal(guardrails.getDecision().allowUnattended, true);

  const throttled = guardrails.updateTelemetry({
    batteryPct: 22,
    charging: false,
    network: "cellular",
  });
  assert.equal(throttled.allowUnattended, true);
  assert.equal(throttled.shouldPause, false);
  assert.equal(throttled.intervalMultiplier, 2);

  const lowBatPause = guardrails.updateTelemetry({
    batteryPct: 12,
    charging: false,
    network: "wifi",
  });
  assert.equal(lowBatPause.shouldPause, true);
  assert.ok(lowBatPause.reasons.includes("LOW_BATTERY"));

  const chargingRecovery = guardrails.updateTelemetry({
    batteryPct: 12,
    charging: true,
    network: "wifi",
  });
  assert.equal(chargingRecovery.shouldPause, false);

  guardrails.recordTickOutcome({ ok: false });
  assert.equal(guardrails.getDecision().shouldPause, false);
  const tripped = guardrails.recordTickOutcome({ ok: false });
  assert.equal(tripped.shouldPause, true);
  assert.ok(tripped.reasons.includes("ERROR_CIRCUIT_BREAKER"));
});
