import test from "node:test";
import assert from "node:assert/strict";

import { createAndroidBackgroundWorker } from "../../src/engine/androidBackgroundWorker.js";
import { createReownWalletConnectAdapter } from "../../src/session/multiWalletSessionClient.js";

const ROUTER_BASE = "0x2626664c2603336E57B271c5C0b26F421741e481";
const OTHER_TARGET = "0x9999999999999999999999999999999999999999";
const SWAP_SELECTOR_DATA = "0x04e45aaf0000000000000000000000000000000000000000000000000000000000000001";
const APPROVE_SELECTOR_DATA = "0x095ea7b30000000000000000000000000000000000000000000000000000000000000001";

test("createAndroidBackgroundWorker persists state across ticks and manages start/stop lifecycle", async () => {
  let persisted = null;
  let saveCalls = 0;

  const intervals = [];
  const worker = createAndroidBackgroundWorker({
    intervalMs: 15_000,
    loadStateFn: async () => persisted,
    saveStateFn: async (next) => {
      saveCalls += 1;
      persisted = next;
    },
    tickInputProvider: async ({ nowMs }) => ({
      nowMs,
      maxTriggersPerTick: 2,
      rules: [],
      telemetryByRule: {},
    }),
    setIntervalFn: (fn, ms) => {
      const id = intervals.length + 1;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearIntervalFn: (id) => {
      const entry = intervals.find((item) => item.id === id);
      if (entry) entry.cleared = true;
    },
  });

  assert.equal(worker.getStatus().running, false);
  assert.equal(worker.getStatus().hasPersistedState, false);

  const first = await worker.runOnce({ nowMs: 1_700_000_000_000 });
  assert.ok(first.result);
  assert.equal(saveCalls, 1);
  assert.equal(persisted.lastTickAtMs, 1_700_000_000_000);
  assert.equal(worker.getStatus().hasPersistedState, true);

  worker.start({ runImmediately: false });
  assert.equal(worker.getStatus().running, true);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 15_000);

  worker.stop();
  assert.equal(worker.getStatus().running, false);
  assert.equal(intervals[0].cleared, true);
});

test("createReownWalletConnectAdapter enforces ERC-7579 scope and forwards valid transactions", async () => {
  const dispatched = [];
  let disconnectedTopic = null;

  const adapter = createReownWalletConnectAdapter({
    nowFn: () => 1_700_000_000_000,
    transport: {
      connect: async () => ({
        topic: "wc-session-alpha",
        accounts: ["0x1111111111111111111111111111111111111111"],
        chainIds: [8453],
      }),
      sendTransaction: async (payload) => {
        dispatched.push(payload);
        return { txHash: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" };
      },
      disconnect: async ({ topic }) => {
        disconnectedTopic = topic;
      },
    },
  });

  const session = await adapter.connectWalletSession({
    walletLabel: "Rabby",
    chains: [8453],
    sessionMetadata: {
      spendLimitWei: "500000000000000000",
      erc7579: {
        allowedTargets: [ROUTER_BASE],
        allowedSelectors: ["0x04e45aaf"],
      },
    },
  });

  assert.equal(session.sessionId, "wc-session-alpha");
  assert.equal(adapter.listActiveSessions().length, 1);

  await assert.rejects(
    () =>
      adapter.sendScopedTransaction({
        sessionId: session.sessionId,
        tx: {
          to: OTHER_TARGET,
          data: SWAP_SELECTOR_DATA,
          valueWei: "0",
        },
      }),
    /Scoped session rejected transaction/
  );

  await assert.rejects(
    () =>
      adapter.sendScopedTransaction({
        sessionId: session.sessionId,
        tx: {
          to: ROUTER_BASE,
          data: APPROVE_SELECTOR_DATA,
          valueWei: "0",
        },
      }),
    /Scoped session rejected transaction/
  );

  const receipt = await adapter.sendScopedTransaction({
    sessionId: session.sessionId,
    tx: {
      to: ROUTER_BASE,
      data: SWAP_SELECTOR_DATA,
      valueWei: "100000000000000000",
    },
  });

  assert.equal(dispatched.length, 1);
  assert.equal(receipt.txHash.startsWith("0x"), true);

  await adapter.disconnectWalletSession(session.sessionId);
  assert.equal(disconnectedTopic, "wc-session-alpha");
  assert.equal(adapter.listActiveSessions().length, 0);
});
