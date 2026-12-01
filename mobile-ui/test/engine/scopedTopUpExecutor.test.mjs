import test from "node:test";
import assert from "node:assert/strict";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createSessionTopUpExecutionGuard } from "../../src/session/sessionTopUpExecutionGuard.js";
import { createScopedTopUpExecutor } from "../../src/chain/scopedTopUpExecutor.js";

test("scopedTopUpExecutor submits via bundler or Reown transport, routes out-of-scope to fallback, and records receipts", async () => {
  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: { paused: false, maxTokenSlots: 2, rules: [], fallbackQueue: [] },
  });

  const routerAddr = "0x5555555555555555555555555555555555555555";
  const session = {
    id: "sess-1",
    allowedChains: [8453, 42161],
    allowedTargets: [routerAddr],
    allowedSelectors: ["0xa9059cbb"],
    spendCapRaw: "100000000",
    spentRaw: "0",
    expiresAtMs: 500_000,
    revoked: false,
  };

  const guard = createSessionTopUpExecutionGuard({
    deckState,
    getSession: () => session,
    getChainCapabilities: () => ({ 8453: { eip7702Supported: true, erc7579Enabled: true } }),
    executeTopUp: async () => ({ guarded: true }),
  });

  const recorded = [];
  const executor = createScopedTopUpExecutor({
    guard,
    preferredMode: "BUNDLER",
    bundlerTransport: {
      sendUserOperation: async (item) => ({ userOpHash: `0xop_${item.ruleId}` }),
    },
    reownTransport: {
      sendTransaction: async (item) => ({ txHash: `0xreown_${item.ruleId}` }),
    },
    recordReceipt: async (r) => recorded.push(r),
  });

  // 1. Bundler path
  const rBundler = await executor.executeScopedTopUp(
    {
      ruleId: "topup-bundler",
      chainId: 8453,
      asset: "USDC",
      target: routerAddr,
      selector: "0xa9059cbb",
      amountRaw: "10000000",
    },
    { nowMs: 100_000, transportMode: "BUNDLER" },
  );
  assert.equal(rBundler.ok, true);
  assert.equal(rBundler.submitted, true);
  assert.equal(rBundler.transport, "BUNDLER");
  assert.equal(rBundler.txHash, "0xop_topup-bundler");

  // 2. Reown / WalletConnect path
  const rReown = await executor.executeScopedTopUp(
    {
      ruleId: "topup-reown",
      chainId: 8453,
      asset: "USDC",
      target: routerAddr,
      selector: "0xa9059cbb",
      amountRaw: "5000000",
    },
    { nowMs: 101_000, transportMode: "REOWN_WALLETCONNECT" },
  );
  assert.equal(rReown.ok, true);
  assert.equal(rReown.submitted, true);
  assert.equal(rReown.transport, "REOWN_WALLETCONNECT");
  assert.equal(rReown.txHash, "0xreown_topup-reown");

  // 3. Out-of-scope target -> fallback queue + ROUTED_TO_FALLBACK receipt
  const rBlocked = await executor.executeScopedTopUp(
    {
      ruleId: "topup-blocked",
      chainId: 8453,
      asset: "USDC",
      target: "0x9999999999999999999999999999999999999999",
      selector: "0xa9059cbb",
      amountRaw: "5000000",
    },
    { nowMs: 102_000 },
  );
  assert.equal(rBlocked.ok, false);
  assert.equal(rBlocked.submitted, false);
  assert.equal(rBlocked.routedToFallback, true);
  assert.equal(deckState.getState().fallbackQueue.length, 1);

  assert.equal(recorded.length, 3);
  assert.equal(recorded[2].status, "ROUTED_TO_FALLBACK");
});
