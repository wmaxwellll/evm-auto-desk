import assert from "node:assert/strict";
import { buildMultiWalletBatchPlan } from "../src/engine/multiWalletBatchPlanner.js";
import { runBoundedRuleTick } from "../src/engine/backgroundRuleRunner.js";
import {
  defaultMemoryStorage,
  updateHighWaterMark,
  upsertWorkflowRun,
  saveExecutionStateToStorage,
  loadExecutionStateFromStorage,
} from "../src/state/executionStateStore.js";
import { requestScopedSessionPermission, upsertSessionInRegistry } from "../src/session/multiWalletSessionClient.js";
import { retryUnwindRun } from "../../engine-core/src/workflows/crossChainWorkflowEngine.js";
import { createAuditEntry, appendAuditEntry } from "../src/session/executionAuditJournal.js";

const now = 1_800_000_500_000;

// 1. Multi-wallet batch planning with cumulative batch spend cap
const { session: s1 } = await requestScopedSessionPermission({
  walletId: "wallet-base",
  providerName: "Rabby",
  account: "0x1111111111111111111111111111111111111111",
  chainId: 8453,
  spendLimitWei: "1000",
  nowMs: now,
});
const { session: s2 } = await requestScopedSessionPermission({
  walletId: "wallet-arb",
  providerName: "MetaMask",
  account: "0x2222222222222222222222222222222222222222",
  chainId: 42161,
  spendLimitWei: "1000",
  nowMs: now,
});
const registry = upsertSessionInRegistry(upsertSessionInRegistry([], s1), s2);

const batchPlan = buildMultiWalletBatchPlan({
  batchId: "e2e-batch-1",
  ruleId: "e2e-rule-1",
  sessionRegistry: registry,
  maxBatchSpendWei: "300",
  nowMs: now,
  actions: [
    { kind: "SWAP", walletId: "wallet-base", chainId: 8453, to: "0x3333333333333333333333333333333333333333", valueWei: "200" },
    { kind: "SWAP", walletId: "wallet-arb", chainId: 42161, to: "0x4444444444444444444444444444444444444444", valueWei: "200" },
  ],
});
assert.equal(batchPlan.plannedItems.length, 1);
assert.equal(batchPlan.blockedItems.length, 1);
assert.equal(batchPlan.totalBatchSpendWei, "200");

// 2. Bounded background rule tick with stale feed guard and trigger cap
const tickRes = await runBoundedRuleTick({
  nowMs: now + 5_000,
  maxMarketAgeMs: 30_000,
  maxTriggersPerTick: 1,
  rules: [
    { id: "rule-stale", chainId: 8453, trigger: { type: "TRAILING_STOP_BRACKET", params: { trailPct: 5 } } },
    { id: "rule-active-1", chainId: 8453, maxGasGwei: 30, trigger: { type: "TRAILING_STOP_BRACKET", params: { trailPct: 10 } } },
    { id: "rule-active-2", chainId: 8453, maxGasGwei: 30, trigger: { type: "TRAILING_STOP_BRACKET", params: { trailPct: 10 } } },
  ],
  telemetryByRule: {
    "rule-stale": { price: 90, highWaterMark: 120, gasGwei: 2, updatedAtMs: now - 120_000 },
    "rule-active-1": { price: 105, highWaterMark: 120, gasGwei: 2, updatedAtMs: now + 2_000 },
    "rule-active-2": { price: 105, highWaterMark: 120, gasGwei: 2, updatedAtMs: now + 2_000 },
  },
});
assert.equal(tickRes.triggeredCount, 1);
assert.equal(tickRes.haltedByCap, true);

// 3. Persistent state store round-trip for runs and high-water marks
let marks = updateHighWaterMark({}, "ETH-USDC:8453", 3400, { nowMs: now });
marks = updateHighWaterMark(marks, "ETH-USDC:8453", 3520, { nowMs: now + 1_000 });
const runs = upsertWorkflowRun([], {
  runId: "e2e-run-1",
  ruleId: "rule-active-1",
  chainId: 8453,
  status: "awaiting_recovery",
  compensatedKeys: ["e2e-run-1:compensate:1"],
  steps: [
    { index: 0, kind: "SWAP", chainId: 8453, status: "compensation_failed", txRef: "0xabc1" },
    { index: 1, kind: "BRIDGE", chainId: 42161, status: "compensated", txRef: "0xabc2" },
  ],
});

await saveExecutionStateToStorage(defaultMemoryStorage, { runs, highWaterMarks: marks, nowMs: now + 2_000 });
const restored = await loadExecutionStateFromStorage(defaultMemoryStorage);
assert.equal(restored.runs.length, 1);
assert.equal(restored.highWaterMarks["ETH-USDC:8453"].price, 3520);

// 4. Idempotent unwind recovery
let audit = appendAuditEntry(
  [],
  createAuditEntry({
    eventType: "recovery_test_seed",
    stage: "recovery",
    allowed: true,
    reason: "seeded_for_e2e",
    ruleId: "rule-active-1",
    chainId: 8453,
    nowMs: now + 2_500,
  })
);
const rec = await retryUnwindRun({
  run: restored.runs[0],
  nowMs: now + 3_000,
  auditEntries: audit,
  compensateStepFn: async () => ({ ok: true, txRef: "0xrec_ok" }),
});
assert.ok(rec && rec.run);
assert.equal(rec.run.status, "rolled_back");
assert.equal((rec.run.steps || []).filter((s) => s.status === "compensation_failed").length, 0);

console.log("E2E engine verification passed (batch cap, stale/tick runner, state store, recovery)");
