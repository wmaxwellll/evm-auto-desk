import test from "node:test";
import assert from "node:assert/strict";

import {
  createWakeLockBarController,
  formatLiveBarNotification,
} from "../../src/session/wakeLockBarController.js";

test("createWakeLockBarController acquires and releases wake lock with trading active state and toggle", async () => {
  const calls = [];
  const barUpdates = [];

  const ctrl = createWakeLockBarController({
    initialEnabled: true,
    onBarUpdate: (bar) => barUpdates.push(bar.title),
    wakeLockAdapter: {
      acquire: async () => {
        calls.push("acquire");
        return { ok: true };
      },
      release: async () => {
        calls.push("release");
        return { ok: true };
      },
    },
  });

  await ctrl.syncTradingContext({
    mode: "ACTIVE",
    tradingActive: true,
    activeRuleCount: 3,
    pendingApprovalCount: 1,
  });

  assert.equal(ctrl.getState().wakeLockHeld, true);
  assert.match(ctrl.getState().bar.title, /Live Trading · Wake Lock On · 3 rules · 1 approval/);
  assert.deepEqual(calls, ["acquire"]);

  await ctrl.setWakeLockEnabled(false);
  assert.equal(ctrl.getState().wakeLockHeld, false);
  assert.match(ctrl.getState().bar.title, /Wake Lock Off/);
  assert.deepEqual(calls, ["acquire", "release"]);
  assert.ok(barUpdates.length >= 2);
});

test("formatLiveBarNotification reflects paused and syncing states cleanly", () => {
  const pausedBar = formatLiveBarNotification({
    mode: "PAUSED",
    wakeLockEnabled: false,
    wakeLockHeld: false,
  });
  assert.equal(pausedBar.ongoing, false);
  assert.equal(pausedBar.title, "Paused · Wake Lock Off");
});
