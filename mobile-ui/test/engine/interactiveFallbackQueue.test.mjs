import test from "node:test";
import assert from "node:assert/strict";

import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";

test("createInteractiveFallbackQueue deduplicates items and approves via interactive executor", async () => {
  let now = 10_000;
  const executed = [];
  const updates = [];

  const queue = createInteractiveFallbackQueue({
    nowFn: () => now,
    onChange: (list) => updates.push(list.length),
    onExecuteInteractive: async (entry) => {
      executed.push(entry.idempotencyKey);
      return { mode: "INTERACTIVE_WALLETCONNECT_FALLBACK", txHash: "0x" + "99".repeat(32) };
    },
  });

  const first = queue.enqueue({
    idempotencyKey: "fb-1",
    tickId: "tick-1",
    reasons: ["UNATTENDED_NOT_ALLOWED"],
    rule: { id: "rule-1", amountInWei: "500000" },
  });
  assert.equal(first.deduplicated, false);
  assert.equal(queue.listPending().length, 1);

  const dup = queue.enqueue({
    idempotencyKey: "fb-1",
    tickId: "tick-2",
    reasons: ["UNATTENDED_NOT_ALLOWED"],
    rule: { id: "rule-1", amountInWei: "500000" },
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(queue.listPending().length, 1);

  now = 12_000;
  const approved = await queue.approve("fb-1");
  assert.equal(approved.ok, true);
  assert.equal(approved.item.status, "APPROVED_EXECUTED");
  assert.equal(queue.listPending().length, 0);
  assert.deepEqual(executed, ["fb-1"]);
  assert.ok(updates.length >= 2);
});

test("createInteractiveFallbackQueue supports rejection and expiration", () => {
  let now = 20_000;
  const queue = createInteractiveFallbackQueue({ nowFn: () => now });

  queue.enqueue({
    idempotencyKey: "fb-reject",
    expiresAtMs: 50_000,
    rule: { id: "rule-a" },
  });
  queue.enqueue({
    idempotencyKey: "fb-expire",
    expiresAtMs: 25_000,
    rule: { id: "rule-b" },
  });

  const rej = queue.reject("fb-reject", "USER_DECLINED");
  assert.equal(rej.ok, true);
  assert.equal(rej.item.status, "REJECTED");

  now = 30_000;
  const expiredCount = queue.expireStale();
  assert.equal(expiredCount, 1);
  assert.equal(queue.listPending().length, 0);
});
