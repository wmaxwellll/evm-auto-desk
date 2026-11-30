import assert from "node:assert/strict";
import { evaluateTrigger } from "../src/watcher/ruleWatcherService.js";
import { createWorkflowRun, advanceWorkflowRun } from "../src/workflows/crossChainWorkflowEngine.js";

const nowMs = Date.now();
const baseTarget = "0x4200000000000000000000000000000000000006";
const arbTarget = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1";

// 1. Trailing stop tracks peak dynamically and fires on 4% pullback
const t1 = evaluateTrigger(
  { trigger: { type: "TRAILING_STOP", params: { peakPrice: 3500, trailPct: 4 } } },
  { currentPrice: 3600 },
  {}
);
assert.equal(t1.matched, false);
assert.equal(t1.nextTracker.peakPrice, 3600);

const t2 = evaluateTrigger(
  { trigger: { type: "TRAILING_STOP", params: { trailPct: 4 } } },
  { currentPrice: 3440 }, // 4.44% below 3600 peak
  t1.nextTracker
);
assert.equal(t2.matched, true);

// 2. Multi-step workflow blocks unauthorized target before dispatch
const rule = {
  id: "wf-base-to-arb",
  settlement: { maxSlippageBps: 100 },
  sessionPolicy: {
    maxGasGwei: 15,
    maxSpendWei: "1000000000",
    allowedTargets: [baseTarget],
  },
};

const session = {
  account: "0x1111111111111111111111111111111111111111",
  status: "granted",
  revoked: false,
  expiresAt: new Date(nowMs + 3600_000).toISOString(),
  spendLimitWei: "1000000000",
  allowedTargets: [baseTarget],
};

const run = createWorkflowRun({
  runId: "run-001",
  ruleId: rule.id,
  idempotencyKey: "idem-001",
  nowMs,
  steps: [
    { kind: "SWAP", chainId: 84532, to: baseTarget, valueWei: "250000000", data: "0x1234" },
    { kind: "BRIDGE", chainId: 84532, to: arbTarget, valueWei: "0", data: "0x5678" },
  ],
});

const afterAdvance = await advanceWorkflowRun({
  run,
  rule,
  session,
  market: { gasGwei: 3 },
  nowMs,
  dispatchStepFn: async (step) => ({ txRef: `sim-${step.kind.toLowerCase()}` }),
});

assert.equal(afterAdvance.steps[0].status, "completed");
assert.equal(afterAdvance.steps[1].status, "blocked");
assert.equal(afterAdvance.status, "paused_on_guard");

console.log("ALL ENGINE CHECKS PASSED:", {
  trailingStopReason: t2.reason,
  workflowStatus: afterAdvance.status,
  step0: afterAdvance.steps[0].txRef,
  step1Error: afterAdvance.steps[1].error,
});
