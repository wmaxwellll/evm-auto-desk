import test from "node:test";
import assert from "node:assert/strict";

import { createReownSignTransport } from "../../src/session/reownSignTransport.js";
import { createStage1ReownBundlerBridge } from "../../src/session/stage1SessionCapabilityMatrix.js";

const ROUTER_BASE = "0x2626664c2603336E57B271c5C0b26F421741e481";
const SWAP_DATA = "0x04e45aaf" + "00".repeat(64);

test("createReownSignTransport normalizes CAIP-10 accounts and dispatches eth_sendTransaction", async () => {
  const seenRequests = [];
  const disconnectedTopics = [];

  const mockSignClient = {
    connect: async ({ chains }) => ({
      uri: "wc:reown-sign-uri-123@2?relay-protocol=irn",
      approval: async () => ({
        topic: "topic-reown-01",
        chainIds: chains,
        namespaces: {
          eip155: {
            accounts: ["eip155:8453:0x1111111111111111111111111111111111111111"],
          },
        },
      }),
    }),
    request: async (req) => {
      seenRequests.push(req);
      return "0x" + "99".repeat(32);
    },
    disconnect: async ({ topic }) => {
      disconnectedTopics.push(topic);
    },
  };

  const reownTransport = createReownSignTransport({ signClient: mockSignClient });
  const bridge = createStage1ReownBundlerBridge({
    nowFn: () => 1_700_000_000_000,
    reownTransport,
  });

  const paired = await bridge.pairSessionWithCapabilities({
    walletLabel: "Rabby",
    chainId: 8453,
    sessionMetadata: {
      spendLimitWei: "2000000000000000000",
      erc7579: { allowedTargets: [ROUTER_BASE], allowedSelectors: ["0x04e45aaf"] },
    },
  });

  assert.deepEqual(paired.capability.accounts, ["0x1111111111111111111111111111111111111111"]);

  const receipt = await bridge.dispatchAutomatedAction({
    sessionId: paired.session.sessionId,
    tx: { to: ROUTER_BASE, data: SWAP_DATA, valueWei: "0" },
  });

  assert.equal(receipt.txHash, "0x" + "99".repeat(32));
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].topic, "topic-reown-01");
  assert.equal(seenRequests[0].chainId, "eip155:8453");
  assert.equal(seenRequests[0].request.method, "eth_sendTransaction");
  assert.equal(seenRequests[0].request.params[0].to, ROUTER_BASE);

  await reownTransport.disconnect({ topic: "topic-reown-01" });
  assert.deepEqual(disconnectedTopics, ["topic-reown-01"]);
});
