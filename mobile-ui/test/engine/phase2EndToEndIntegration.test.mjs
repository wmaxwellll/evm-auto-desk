import test from "node:test";
import assert from "node:assert/strict";
import { createMultiChainBalancePoller } from "../../src/chain/multiChainBalancePoller.js";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createScreenNavigator } from "../../src/session/screenNavigator.js";
import { createRetroBroadcastDeckBinding } from "../../src/session/retroBroadcastDeckBinding.js";
import { createDeckActionDispatcher } from "../../src/session/deckActionDispatcher.js";
import { createLiveBalanceTickRunner } from "../../src/chain/liveBalanceTickRunner.js";
import { createSessionTopUpExecutionGuard } from "../../src/session/sessionTopUpExecutionGuard.js";
import { createScopedTopUpExecutor } from "../../src/chain/scopedTopUpExecutor.js";
import { createFallbackApprovalExecutor } from "../../src/session/fallbackApprovalExecutor.js";

test("Phase 2 end-to-end integration across poller, tick runner, guard, scoped executor, fallback approval, dispatcher, and retro binding", async () => {
  const account = "0x1234567890123456789012345678901234567890";
  const usdcAddr = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const allowedRouter = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const unapprovedTarget = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  let rpcShouldFail = false;
  let usdcHex = "0x00000000000000000000000000000000000000000000000000000000001e8480"; // 2 USDC

  const poller = createMultiChainBalancePoller({
    staleAfterMs: 10_000,
    offlineAfterMs: 30_000,
    callRpc: async (_rpcUrl, method) => {
      if (rpcShouldFail) throw new Error("RPC upstream down");
      if (method === "eth_getBalance") return "0x016345785d8a0000"; // 0.1 ETH
      if (method === "eth_call") return usdcHex;
      throw new Error(`Unsupported RPC method: ${method}`);
    },
    chains: [
      {
        chainId: 8453,
        name: "Base",
        account,
        rpcUrls: ["https://primary.base.test", "https://backup.base.test"],
        tokens: [{ symbol: "USDC", address: usdcAddr }],
      },
    ],
  });

  const initialRules = [
    {
      id: "rule-base-usdc-ok",
      chainId: 8453,
      asset: "USDC",
      target: allowedRouter,
      selector: "0xa9059cbb",
      thresholdRaw: "10000000", // 10 USDC
      topUpAmountRaw: "20000000", // 20 USDC
      enabled: true,
      maxHoldMs: 25_000,
      cooldownMs: 5_000,
      manualTiming: { maxHoldManual: true, cooldownManual: true },
      loop: { enabled: false, maxLoops: 0 },
    },
    {
      id: "rule-base-usdc-blocked-target",
      chainId: 8453,
      asset: "USDC",
      target: unapprovedTarget,
      selector: "0xa9059cbb",
      thresholdRaw: "10000000",
      topUpAmountRaw: "15000000",
      enabled: true,
      maxHoldMs: 25_000,
      cooldownMs: 5_000,
      manualTiming: { maxHoldManual: false, cooldownManual: false },
      loop: { enabled: false, maxLoops: 0 },
    },
  ];
  const ruleById = new Map(initialRules.map((r) => [r.id, r]));

  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: {
      paused: false,
      maxTokenSlots: 2,
      rules: initialRules,
      fallbackQueue: [],
    },
  });

  const navigator = createScreenNavigator({ initialScreen: "LIVE_TRADES" });
  const binding = createRetroBroadcastDeckBinding({ deckState, navigator });
  const dispatcher = createDeckActionDispatcher({ deckState, binding });

  const session = {
    id: "sess-phase2-e2e",
    allowedChains: [8453],
    allowedTargets: [allowedRouter],
    allowedSelectors: ["0xa9059cbb"],
    spendCapRaw: "100000000",
    spentRaw: "0",
    expiresAtMs: 500_000,
    revoked: false,
  };

  const guard = createSessionTopUpExecutionGuard({
    deckState,
    getSession: () => session,
    getChainCapabilities: () => ({
      8453: { eip7702Supported: true, erc7579Enabled: true },
    }),
    executeTopUp: async () => ({ guarded: true }),
  });

  const receipts = [];
  const scopedExecutor = createScopedTopUpExecutor({
    guard,
    preferredMode: "BUNDLER",
    bundlerTransport: {
      sendUserOperation: async (item) => ({ userOpHash: `0xuserop_${item.ruleId}` }),
    },
    reownTransport: {
      sendTransaction: async (item) => ({ txHash: `0xreown_${item.ruleId}` }),
    },
    recordReceipt: async (r) => receipts.push(r),
  });

  const approvalExecutor = createFallbackApprovalExecutor({
    deckState,
    scopedExecutor,
    binding,
  });

  const runner = createLiveBalanceTickRunner({
    poller,
    deckState,
    binding,
    onExecuteTopUp: async (item, { nowMs }) => {
      const srcRule = ruleById.get(item.ruleId) || {};
      return scopedExecutor.executeScopedTopUp(
        {
          ...srcRule,
          ...item,
          target: item.target ?? srcRule.target,
          selector: item.selector ?? srcRule.selector,
        },
        {
          nowMs,
          transportMode: "BUNDLER",
        },
      );
    },
  });

  // Step 1: Tick at 100_000ms -> rule-base-usdc-ok executes via bundler; rule-base-usdc-blocked-target goes to fallbackQueue
  const t1 = await runner.runTick({ nowMs: 100_000 });
  assert.equal(t1.pollSnapshot.bridgeStatus, "LIVE");
  assert.equal(t1.triggeredActions.length, 2);
  assert.equal(t1.triggeredActions[0].result.submitted, true);
  assert.equal(t1.triggeredActions[0].result.txHash, "0xuserop_rule-base-usdc-ok");
  assert.equal(t1.triggeredActions[1].result.routedToFallback, true);
  assert.equal(deckState.getState().fallbackQueue.length, 1);

  // Step 2: Switch to FALLBACK_QUEUE channel via dispatcher, then approve & execute queued item via Reown
  const navRes = dispatcher.dispatch({ type: "SWITCH_CHANNEL", payload: { screen: "FALLBACK_QUEUE" } });
  assert.equal(navRes.ok, true);
  assert.equal(navRes.snapshot.navState.activeScreen, "FALLBACK_QUEUE");

  const queuedId = deckState.getState().fallbackQueue[0].id;
  const approveRes = await approvalExecutor.approveAndExecute(queuedId, {
    note: "approved in E2E test",
    overrideItem: { target: allowedRouter },
    transportMode: "REOWN_WALLETCONNECT",
    nowMs: 102_000,
  });
  assert.equal(approveRes.execution.ok, true);
  assert.equal(approveRes.execution.transport, "REOWN_WALLETCONNECT");
  assert.equal(deckState.getState().fallbackQueue.length, 0);

  // Step 3: Raise balance above threshold (50 USDC) and pause deck globally via dispatcher
  usdcHex = "0x0000000000000000000000000000000000000000000000000000000002faf080"; // 50 USDC
  const pauseRes = dispatcher.dispatch({ type: "SET_GLOBAL_PAUSED", payload: { paused: true }, nowMs: 108_000 });
  assert.equal(pauseRes.ok, true);

  const t2 = await runner.runTick({ nowMs: 108_000 });
  assert.equal(t2.plan.selected.length, 0);
  assert.match(t2.deckSnapshot.retroView.ticker, /HOLD-DECK/);

  // Step 4: Simulate RPC outage past staleAfterMs (10s after 108_000 -> 120_000) and offlineAfterMs (30s after 108_000 -> 145_000)
  rpcShouldFail = true;
  const tStale = await runner.runTick({ nowMs: 120_000 });
  assert.equal(tStale.pollSnapshot.bridgeStatus, "STALE");

  const tOffline = await runner.runTick({ nowMs: 145_000 });
  assert.equal(tOffline.pollSnapshot.bridgeStatus, "OFFLINE");
  assert.ok(receipts.length >= 3);

  binding.destroy();
});
