import test from "node:test";
import assert from "node:assert/strict";

import { createTickLoopService } from "../../src/backend/tickLoopService.js";

test("createTickLoopService prevents overlapping ticks and runs scheduled ticks cleanly", async () => {
  let releaseFirstTick;
  const firstTickGate = new Promise((resolve) => {
    releaseFirstTick = resolve;
  });

  let callIndex = 0;
  const mockRunner = {
    runTick: async ({ tickId }) => {
      callIndex += 1;
      if (callIndex === 1) {
        await firstTickGate;
      }
      return { tickId, outcomes: [{ ruleId: `r-${callIndex}`, status: "EXECUTED_UNATTENDED" }] };
    },
  };

  let scheduledCallback = null;
  let clearedTimer = null;

  const loop = createTickLoopService({
    ruleRunner: mockRunner,
    getRules: () => [{ id: "rule-1", enabled: true }],
    intervalMs: 5_000,
    nowFn: () => 200_000,
    setIntervalFn: (fn, ms) => {
      assert.equal(ms, 5_000);
      scheduledCallback = fn;
      return "loop-timer-1";
    },
    clearIntervalFn: (id) => {
      clearedTimer = id;
    },
  });

  loop.start({ immediate: true });
  assert.equal(loop.getStatus().running, true);
  assert.equal(loop.getStatus().inFlight, true);

  const overlapRes = await loop.runNow({ tickId: "overlap-attempt" });
  assert.equal(overlapRes.skipped, true);
  assert.equal(loop.getStatus().skippedOverlaps, 1);

  releaseFirstTick();
  await loop.stop({ waitForInFlight: true });

  assert.equal(loop.getStatus().running, false);
  assert.equal(loop.getStatus().inFlight, false);
  assert.equal(loop.getStatus().totalTicks, 1);
  assert.equal(clearedTimer, "loop-timer-1");
  assert.equal(typeof scheduledCallback, "function");
});

test("createTickLoopService captures tick errors without throwing out of runNow", async () => {
  let capturedError = null;
  const loop = createTickLoopService({
    ruleRunner: {
      runTick: async () => {
        throw new Error("RPC_TIMEOUT");
      },
    },
    onTickError: (err) => {
      capturedError = err.message;
    },
  });

  const res = await loop.runNow({ tickId: "err-tick" });
  assert.equal(res.skipped, false);
  assert.equal(res.error, "RPC_TIMEOUT");
  assert.equal(capturedError, "RPC_TIMEOUT");
  assert.equal(loop.getStatus().lastError, "RPC_TIMEOUT");
});
