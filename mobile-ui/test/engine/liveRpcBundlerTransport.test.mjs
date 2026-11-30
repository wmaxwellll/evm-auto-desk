import test from "node:test";
import assert from "node:assert/strict";

import { createHttpRpcBundlerTransport } from "../../src/session/liveRpcBundlerTransport.js";

const TARGET = "0x7683000000000000000000000000000000007683";

test("createHttpRpcBundlerTransport submits UserOperations and reads gas price via JSON-RPC", async () => {
  const calls = [];
  const opHash = "0x" + "ab".repeat(32);

  const transport = createHttpRpcBundlerTransport({
    rpcUrlByChain: { 8453: "https://rpc-base.example.invalid" },
    bundlerUrlByChain: { 8453: "https://bundler-base.example.invalid" },
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, method: body.method, params: body.params });

      if (body.method === "eth_sendUserOperation") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ jsonrpc: "2.0", id: body.id, result: opHash }),
        };
      }
      if (body.method === "eth_gasPrice") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ jsonrpc: "2.0", id: body.id, result: "0x3b9aca00" }),
        };
      }
      return { ok: false, status: 400 };
    },
  });

  const gasPriceWei = await transport.getGasPriceWei(8453);
  assert.equal(gasPriceWei, "1000000000");

  const receipt = await transport.sendUserOperation({
    sessionId: "sess-1",
    mode: "ERC7579_SMART_ACCOUNT",
    chainId: 8453,
    tx: {
      to: TARGET,
      data: "0x76830001" + "00".repeat(32),
      valueWei: "0",
    },
  });

  assert.equal(receipt.userOpHash, opHash);
  assert.equal(receipt.txHash, opHash);
  assert.equal(calls[0].url, "https://rpc-base.example.invalid");
  assert.equal(calls[1].url, "https://bundler-base.example.invalid");
  assert.equal(calls[1].method, "eth_sendUserOperation");
});

test("createHttpRpcBundlerTransport surfaces JSON-RPC errors cleanly", async () => {
  const transport = createHttpRpcBundlerTransport({
    bundlerUrlByChain: { 42161: "https://bundler-arb.example.invalid" },
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32500, message: "session key scope rejected" },
        }),
      };
    },
  });

  await assert.rejects(
    () =>
      transport.sendUserOperation({
        sessionId: "sess-2",
        mode: "EIP7702_SESSION",
        chainId: 42161,
        tx: { to: TARGET, data: "0x1234", valueWei: "0" },
      }),
    /session key scope rejected/
  );
});
