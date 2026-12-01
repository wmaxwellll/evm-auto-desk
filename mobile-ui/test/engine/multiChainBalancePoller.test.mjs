import test from "node:test";
import assert from "node:assert/strict";
import {
  createMultiChainBalancePoller,
  classifyHeartbeatStatus,
} from "../../src/chain/multiChainBalancePoller.js";

test("multiChainBalancePoller fails over RPCs, reads native and ERC-20 balances, and classifies LIVE/STALE/OFFLINE", async () => {
  const wallet = "0x1111111111111111111111111111111111111111";
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

  let failPrimary = true;

  const poller = createMultiChainBalancePoller({
    staleAfterMs: 10_000,
    offlineAfterMs: 30_000,
    callRpc: async (rpcUrl, method) => {
      if (rpcUrl.includes("primary") && failPrimary) {
        throw new Error("primary RPC timeout");
      }
      if (method === "eth_getBalance") {
        return "0xde0b6b3a7640000"; // 1 ETH in wei
      }
      if (method === "eth_call") {
        return "0x0000000000000000000000000000000000000000000000000000000005f5e100"; // 100 USDC (6 dec)
      }
      throw new Error("unsupported method");
    },
    chains: [
      {
        chainId: 8453,
        name: "Base",
        account: wallet,
        rpcUrls: ["https://primary.base.example", "https://backup.base.example"],
        tokens: [{ symbol: "USDC", address: usdc }],
      },
    ],
  });

  // Tick 1: primary fails, backup succeeds -> LIVE
  const snap1 = await poller.pollAll(100_000);
  assert.equal(snap1.bridgeStatus, "LIVE");
  assert.equal(snap1.chains[0].status, "LIVE");
  assert.equal(snap1.chains[0].activeRpcUrl, "https://backup.base.example");
  assert.equal(snap1.chains[0].nativeBalanceRaw, "1000000000000000000");
  assert.equal(snap1.chains[0].tokens.USDC, "100000000");

  // Succeed at 100_000, then fail all RPCs at 112_000 (STALE) and 135_000 (OFFLINE)
  let allDown = false;
  const pollerTransition = createMultiChainBalancePoller({
    staleAfterMs: 10_000,
    offlineAfterMs: 30_000,
    callRpc: async (_rpcUrl, method) => {
      if (allDown) {
        throw new Error("all RPCs down");
      }
      if (method === "eth_getBalance") {
        return "0xde0b6b3a7640000";
      }
      if (method === "eth_call") {
        return "0x0000000000000000000000000000000000000000000000000000000005f5e100";
      }
      throw new Error("unsupported method");
    },
    chains: [
      {
        chainId: 8453,
        name: "Base",
        account: wallet,
        rpcUrls: ["https://primary.base.example"],
        tokens: [{ symbol: "USDC", address: usdc }],
      },
    ],
  });

  await pollerTransition.pollAll(100_000);
  allDown = true;

  const staleSnap = await pollerTransition.pollAll(112_000);
  assert.equal(staleSnap.bridgeStatus, "STALE");
  assert.equal(staleSnap.chains[0].status, "STALE");
  assert.equal(staleSnap.chains[0].nativeBalanceRaw, "1000000000000000000");

  const offlineSnap = await pollerTransition.pollAll(135_000);
  assert.equal(offlineSnap.bridgeStatus, "OFFLINE");
  assert.equal(classifyHeartbeatStatus({ lastSuccessAtMs: null, nowMs: 135_000 }), "OFFLINE");
});
