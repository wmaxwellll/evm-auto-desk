import test from "node:test";
import assert from "node:assert/strict";

import { createExecutionReceiptLedger } from "../../src/session/executionReceiptLedger.js";

test("createExecutionReceiptLedger records, updates by idempotencyKey, filters, and enforces cap", () => {
  let now = 10_000;
  const seenOutcomes = [];

  const ledger = createExecutionReceiptLedger({
    maxEntries: 3,
    nowFn: () => now,
    onReceipt: (entry) => seenOutcomes.push(`${entry.outcome}:${entry.revisionCount}`),
  });

  ledger.record({
    idempotencyKey: "tick-1:rule-a",
    ruleId: "rule-a",
    chainId: 8453,
    outcome: "QUEUED_FALLBACK",
    mode: "FALLBACK_QUEUE",
    detail: "Requires interactive wallet sign-off",
  });

  now = 10_500;
  const updated = ledger.record({
    idempotencyKey: "tick-1:rule-a",
    ruleId: "rule-a",
    chainId: 8453,
    outcome: "APPROVED_EXECUTED",
    mode: "INTERACTIVE_FALLBACK",
    txHash: "0xabc123",
    detail: "Approved by user",
  });

  assert.equal(updated.revisionCount, 2);
  assert.equal(updated.txHash, "0xabc123");
  assert.equal(ledger.list().length, 1);
  assert.deepEqual(seenOutcomes, ["QUEUED_FALLBACK:1", "APPROVED_EXECUTED:2"]);

  now = 11_000;
  ledger.record({ idempotencyKey: "k2", ruleId: "rule-b", outcome: "EXECUTED_UNATTENDED" });
  now = 12_000;
  ledger.record({ idempotencyKey: "k3", ruleId: "rule-c", outcome: "EXECUTED_UNATTENDED" });
  now = 13_000;
  ledger.record({ idempotencyKey: "k4", ruleId: "rule-d", outcome: "REJECTED" });

  assert.equal(ledger.list().length, 3);
  assert.equal(ledger.getByIdempotencyKey("tick-1:rule-a"), null);

  const summary = ledger.getSummary();
  assert.equal(summary.total, 3);
  assert.equal(summary.byOutcome.EXECUTED_UNATTENDED, 2);
  assert.equal(summary.byOutcome.REJECTED, 1);
  assert.equal(summary.latest.idempotencyKey, "k4");
});
