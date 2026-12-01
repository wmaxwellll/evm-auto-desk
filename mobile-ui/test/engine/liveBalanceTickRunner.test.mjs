import test from "node:test";
import assert from "node:assert/strict";
import { createMultiChainBalancePoller } from "../../src/chain/multiChainBalancePoller.js";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createScreenNavigator } from "../../src/session/screenNavigator.js";
import { createRetroBroadcastDeckBinding } from "../../src/session/retroBroadcastDeckBinding.js";
import { createLiveBalanceTickRunner } from "../../src/chain/liveBalanceTickRunner.js";

test("liveBalanceTickRunner evaluates top-up rules from polled balances and updates retroBroadcastDeckBinding", async () => {
  const wallet = "0x2222222222222222222222222222222222222222";
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

  const usdcHex = "0x00000000000000000000000000000000000000000000000000000000001e8480"; // 2 USDC (6 dec)

  const poller = createMultiChainBalancePoller({
    callRpc: async (_rpcUrl, method) => {
      if (method === "eth_getBalance") return "0x016345785d8a0000"; // 0.1 ETH
      if (method === "eth_call") return usdcHex;
      throw new Error("unsupported method");
    },
    chains: [
      {
        chainId: 8453,
        name: "Base",
        account: wallet,
        rpcUrls: ["https://rpc.base.example"],
        tokens: [{ symbol: "USDC", address: usdc }],
      },
    ],
  });

  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: {
      paused: false,
      maxTokenSlots: 2,
      rules: [
        {
          id: "usdc-topup-base",
          chainId: 8453,
          asset: "USDC",
          thresholdRaw: "10000000", // 10 USDC threshold
          topUpAmountRaw: "25000000", // 25 USDC top-up
          enabled: true,
          maxHoldMs: 30_000,
          cooldownMs: 10_000,
          manualTiming: { maxHoldManual: true, cooldownManual: true },
          loop: { enabled: false, maxLoops: 0 },
        },
      ],
      fallbackQueue: [],
    },
  });

  const navigator = createScreenNavigator({ initialScreen: "LIVE_TRADES" });
  const binding = createRetroBroadcastDeckBinding({ deckState, navigator });
  const executed = [];

  const runner = createLiveBalanceTickRunner({
    poller,
    deckState,
    binding,
    onExecuteTopUp: async (item) => {
      executed.push(item.ruleId);
      return { ok: true };
    },
  });

  // Tick 1: balance is 2 USDC (< 10 USDC threshold) -> triggers top-up once
  const tick1 = await runner.runTick({ nowMs: 50_000 });
  assert.equal(tick1.plan.selected.length, 1);
  assert.equal(tick1.plan.selected[0].ruleId, "usdc-topup-base");
  assert.deepEqual(executed, ["usdc-topup-base"]);
  assert.equal(tick1.deckSnapshot.screenModel.bridgeStatus, "LIVE");
  assert.match(tick1.deckSnapshot.retroView.ticker, /ON-AIR/);

  // Tick 2: 2s later (within 10_000ms cooldown) -> skips duplicate execution
  const tick2 = await runner.runTick({ nowMs: 52_000 });
  assert.equal(tick2.plan.selected.length, 0);
  assert.equal(executed.length, 1);

  binding.destroy();
});
