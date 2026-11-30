import { evaluateTrigger } from "./trigger-evaluator.js";
import { evaluateRulePolicy } from "./policy-engine.js";

export function computeDryRunEvaluation({
  rule = {},
  runnerState = {},
  telemetry = {},
  dryRun = true,
  nowUnix = Math.floor(Date.now() / 1000)
} = {}) {
  const safeDryRun = dryRun !== undefined ? Boolean(dryRun) : true;
  const hasTelemetry =
    telemetry &&
    typeof telemetry === "object" &&
    Object.keys(telemetry).length > 0;

  const trigger = hasTelemetry
    ? evaluateTrigger(rule, { ...telemetry, nowUnix })
    : {
        triggerMet: false,
        kind: rule?.triggerSpec?.kind || "allocation_drift",
        observed: null,
        threshold: rule?.triggerSpec?.thresholdValue ?? null,
        detail: "awaiting_telemetry_in_runner"
      };

  const policy = evaluateRulePolicy(
    {
      dryRun: safeDryRun,
      rule,
      runnerState
    },
    {
      nowUnix,
      triggerMet: Boolean(trigger.triggerMet)
    }
  );

  return {
    evaluatedAtUnix: nowUnix,
    dryRun: safeDryRun,
    trigger,
    policy
  };
}
