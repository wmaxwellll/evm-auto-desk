import test from "node:test";
import assert from "node:assert/strict";

import { createStage1ReownBundlerBridge } from "../../src/session/stage1SessionCapabilityMatrix.js";
import { createCrossWalletIntentRouter } from "../../src/session/crossWalletIntentRouter.js";

const INTENT_SETTLER_BASE = "0x7683000000000000000000000000000000007683";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_ARB = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const OPEN_INTENT_SELECTOR = "0x76830001";

function buildTestBridge(prefix = "wc") {
  let walletSeq = 0;
  return createStage1ReownBundlerBridge({
    nowFn: () => 1_700_000_000_000,
    reownTransport: {
      connect: async ({ chains }) => {
        walletSeq += 1;
        return {
          topic: `${prefix}-${walletSeq}`,
          accounts: [`0x00000000000000000000000000000000000000a${walletSeq}`],
          chainIds: chains,
        };
      },
      sendTransaction: async () => ({
        txHash: "0x" + "cc".repeat(32),
      }),
      disconnect: async () => {},
    },
  });
}

test("executeCrossWalletTrade routes unattended-capable wallets through UNATTENDED_SESSION_EXECUTION", async () => {
  const bridge = buildTestBridge("unattended");
  const scopedMeta = {
    spendLimitWei: "5000000000",
    erc7579: { allowedTargets: [INTENT_SETTLER_BASE], allowedSelectors: [OPEN_INTENT_SELECTOR] },
  };

  const walletA = await bridge.pairSessionWithCapabilities({
    walletLabel: "Rabby",
    chainId: 8453,
    sessionMetadata: scopedMeta,
  });
  const walletB = await bridge.pairSessionWithCapabilities({
    walletLabel: "MetaMask",
    chainId: 42161,
    sessionMetadata: scopedMeta,
  });

  const router = createCrossWalletIntentRouter({
    stage1Bridge: bridge,
    nowFn: () => 1_700_000_000_000,
    intentQuoter: {
      quoteCrossWalletIntent: async () => ({
        intentId: "intent-unattended-01",
        solver: "across-erc7683-solver",
        settlementContract: INTENT_SETTLER_BASE,
        calldata: OPEN_INTENT_SELECTOR + "0".repeat(64),
        nativeValueWei: "0",
        expectedAmountOutWei: "420000000000000000",
      }),
    },
  });

  const result = await router.executeCrossWalletTrade({
    sourceSessionId: walletA.session.sessionId,
    destinationSessionId: walletB.session.sessionId,
    sourceChainId: 8453,
    destinationChainId: 42161,
    inputToken: USDC_BASE,
    outputToken: WETH_ARB,
    amountInWei: "1000000000",
    minAmountOutWei: "415000000000000000",
  });

  assert.equal(result.executionRoute, "UNATTENDED_SESSION_EXECUTION");
  assert.equal(result.unattended, true);
  assert.equal(result.receipt.txHash, "0x" + "cc".repeat(32));
});

test("executeCrossWalletTrade automatically falls back to INTERACTIVE_WALLETCONNECT_FALLBACK for non-session wallets", async () => {
  const bridge = buildTestBridge("fallback");
  const scopedMeta = {
    spendLimitWei: "5000000000",
    erc7579: { allowedTargets: [INTENT_SETTLER_BASE], allowedSelectors: [OPEN_INTENT_SELECTOR] },
  };

  const trustA = await bridge.pairSessionWithCapabilities({
    walletLabel: "Trust Wallet",
    chainId: 8453,
    sessionMetadata: scopedMeta,
  });
  const metaMaskB = await bridge.pairSessionWithCapabilities({
    walletLabel: "MetaMask",
    chainId: 42161,
    sessionMetadata: scopedMeta,
  });

  const promptCalls = [];
  const router = createCrossWalletIntentRouter({
    stage1Bridge: bridge,
    nowFn: () => 1_700_000_000_000,
    onInteractiveApprovalPrompt: async (details) => {
      promptCalls.push(details);
      return { approved: true };
    },
    intentQuoter: {
      quoteCrossWalletIntent: async () => ({
        intentId: "intent-fallback-01",
        settlementContract: INTENT_SETTLER_BASE,
        calldata: OPEN_INTENT_SELECTOR + "0".repeat(64),
        expectedAmountOutWei: "420000000000000000",
      }),
    },
  });

  const result = await router.executeCrossWalletTrade({
    sourceSessionId: trustA.session.sessionId,
    destinationSessionId: metaMaskB.session.sessionId,
    sourceChainId: 8453,
    destinationChainId: 42161,
    inputToken: USDC_BASE,
    outputToken: WETH_ARB,
    amountInWei: "1000000000",
    minAmountOutWei: "415000000000000000",
  });

  assert.equal(result.executionRoute, "INTERACTIVE_WALLETCONNECT_FALLBACK");
  assert.equal(result.unattended, false);
  assert.equal(promptCalls.length, 1);
  assert.equal(result.receipt.txHash, "0x" + "cc".repeat(32));

  await assert.rejects(
    () =>
      router.executeCrossWalletTrade({
        sourceSessionId: trustA.session.sessionId,
        destinationSessionId: metaMaskB.session.sessionId,
        sourceChainId: 8453,
        destinationChainId: 42161,
        inputToken: USDC_BASE,
        outputToken: WETH_ARB,
        amountInWei: "1000000000",
        minAmountOutWei: "415000000000000000",
        requireUnattended: true,
      }),
    /does not support unattended execution/
  );
});
