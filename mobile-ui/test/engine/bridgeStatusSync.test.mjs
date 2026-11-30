import test from "node:test";
import assert from "node:assert/strict";

import {
  createBridgeStatusSync,
  formatBridgeUiSnapshot,
} from "../../src/session/bridgeStatusSync.js";

test("formatBridgeUiSnapshot maps LIVE, STALE, and OFFLINE states cleanly", () => {
  assert.equal(
    formatBridgeUiSnapshot({ status: "LIVE", connected: true, runnerState: "running" }).badgeLabel,
    "Termux Live"
  );
  assert.equal(
    formatBridgeUiSnapshot({ status: "LIVE", connected: true, runnerState: "paused" }).badgeLabel,
    "Termux Paused"
  );
  assert.equal(
    formatBridgeUiSnapshot({ status: "STALE", connected: false, runnerState: "running" }).badgeLabel,
    "Termux Stale"
  );
  assert.equal(formatBridgeUiSnapshot(null).badgeLabel, "Termux Offline");
});

test("createBridgeStatusSync polls bridge status, notifies subscribers, and manages start/stop", async () => {
  let calls = 0;
  const seen = [];
  let scheduledFn = null;
  let clearedId = null;

  const sync = createBridgeStatusSync({
    pollIntervalMs: 2_500,
    getFallbackCount: () => 2,
    setIntervalFn: (fn, ms) => {
      assert.equal(ms, 2_500);
      scheduledFn = fn;
      return "timer-1";
    },
    clearIntervalFn: (id) => {
      clearedId = id;
    },
    bridgeClient: {
      getStatus: async () => {
        calls += 1;
        return {
          status: "LIVE",
          connected: true,
          runnerState: "running",
          source: "http",
          ageMs: 400,
          checkedAtMs: 123_456,
        };
      },
    },
  });

  const unsubscribe = sync.subscribe((snap) => seen.push(snap.badgeLabel));

  const snap = await sync.syncOnce();
  assert.equal(snap.status, "LIVE");
  assert.equal(snap.badgeLabel, "Termux Live");
  assert.equal(snap.pendingFallbackCount, 2);
  assert.equal(calls, 1);
  assert.deepEqual(seen, ["Termux Live"]);

  sync.start({ immediate: false });
  assert.equal(sync.isRunning(), true);
  assert.equal(typeof scheduledFn, "function");

  await scheduledFn();
  assert.equal(calls, 2);

  sync.stop();
  assert.equal(sync.isRunning(), false);
  assert.equal(clearedId, "timer-1");

  unsubscribe();
});
