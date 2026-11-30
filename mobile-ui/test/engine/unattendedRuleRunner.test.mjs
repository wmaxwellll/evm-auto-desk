import test from "node:test";
import assert from "node:assert/strict";

import {
  createUnattendedRuleRunner,
  evaluateSessionScope,
} from "../../src/backend/unattendedRuleRunner.js";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_ARB = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const SWAP_SELECTOR = "0x04e45aaf";

test("evaluateSessionScope enforces chain, target, selector, expiry, and spend cap", () => {
  const session = {
    unattendedAllowed: true,
    expiresAtMs: 2_000_000,
    allowedChainIds: [8453],
    allowedTargets: [USDC_BASE],
    allowedSelectors: [SWAP_SELECTOR],
    maxSpendWei: "1000000000",
    spentWei: "200000000",
  };

  const ok = evaluateSessionScope({
    session,
    chainId: 8453,
    target: USDC_BASE,
    data: SWAP_SELECTOR + "00".repeat(32),
    amountWei: "500000000",
    nowMs: 1_500_000,
  });
  assert.equal(ok.eligible, true);

  const overCap = evaluateSessionScope({
    session,
    chainId: 8453,
    target: USDC_BASE,
    data: SWAP_SELECTOR + "00".repeat(32),
    amountWei: "900000000",
    nowMs: 1_500_000,
  });
  assert.equal(overCap.eligible, false);
  assert.ok(overCap.reasons.includes("SPEND_CAP_EXCEEDED"));
});

test("createUnattendedRuleRunner executes scoped rules idempotently and routes out-of-scope rules to fallback", async () => {
  const calls = [];
  const fallbacks = [];

  const runner = createUnattendedRuleRunner({
    nowFn: () => 1_700_000_000_000,
    sessionsById: {
      "sess-scoped": {
        unattendedAllowed: true,
        expiresAtMs: 1_800_000_000_000,
        allowedChainIds: [8453],
        allowedTargets: [USDC_BASE],
        allowedSelectors: [SWAP_SELECTOR],
        maxSpendWei: "5000000000",
        spentWei: "0",
      },
      "sess-limited": {
        unattendedAllowed: false,
        allowedChainIds: [8453],
      },
    },
    onInteractiveFallback: (item) => fallbacks.push(item),
    intentRouter: {
      executeCrossWalletTrade: async (req) => {
        calls.push(req);
        return { mode: "CROSS_WALLET_INTENT_SETTLEMENT", receipt: { txHash: "0x" + "77".repeat(32) } };
      },
    },
  });

  const rules = [
    {
      id: "rule-auto",
      enabled: true,
      windowBucket: "bucket-1",
      sourceSessionId: "sess-scoped",
      destinationSessionId: "sess-dest",
      sourceChainId: 8453,
      destinationChainId: 42161,
      inputToken: USDC_BASE,
      outputToken: WETH_ARB,
      data: SWAP_SELECTOR + "00".repeat(16),
      amountInWei: "1000000000",
      minAmountOutWei: "400000000000000000",
    },
    {
      id: "rule-fallback",
      enabled: true,
      windowBucket: "bucket-1",
      sourceSessionId: "sess-limited",
      destinationSessionId: "sess-dest",
      sourceChainId: 8453,
      destinationChainId: 42161,
      inputToken: USDC_BASE,
      outputToken: WETH_ARB,
      data: SWAP_SELECTOR + "00".repeat(16),
      amountInWei: "1000000000",
    },
  ];

  const firstTick = await runner.runTick({ rules, tickId: "tick-1" });
  assert.equal(firstTick.outcomes[0].status, "EXECUTED_UNATTENDED");
  assert.equal(firstTick.outcomes[1].status, "PENDING_INTERACTIVE_APPROVAL");
  assert.equal(calls.length, 1);
  assert.equal(fallbacks.length, 1);

  const secondTick = await runner.runTick({ rules, tickId: "tick-2" });
  assert.equal(secondTick.outcomes[0].status, "SKIPPED_DUPLICATE");
  assert.equal(secondTick.outcomes[1].status, "SKIPPED_DUPLICATE");
  assert.equal(calls.length, 1);
  assert.equal(fallbacks.length, 1);
});
