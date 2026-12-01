import test from "node:test";
import assert from "node:assert/strict";
import { createUnattendedRuleRunner } from "../../src/backend/unattendedRuleRunner.js";
import { createInteractiveFallbackQueue } from "../../src/session/interactiveFallbackQueue.js";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_ARB = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const SWAP_SELECTOR = "0x04e45aaf";

test("out-of-scope session-key actions are blocked from autonomous signing and routed to fallback", async () => {
  const nowMs = 1_700_000_000_000;
  const routedTrades = [];
  const fallbackEvents = [];
  const fallbackQueue = createInteractiveFallbackQueue();

  const runner = createUnattendedRuleRunner({
    nowFn: () => nowMs,
    sessionsById: {
      "sess-scoped": {
        unattendedAllowed: true,
        expiresAtMs: nowMs + 3_600_000,
        allowedChainIds: [8453],
        allowedTargets: [USDC_BASE],
        allowedSelectors: [SWAP_SELECTOR],
        maxSpendWei: "5000000000",
        spentWei: "0",
      },
      "sess-no-auto": {
        unattendedAllowed: false,
        expiresAtMs: nowMs + 3_600_000,
        allowedChainIds: [8453],
        allowedTargets: [USDC_BASE],
        allowedSelectors: [SWAP_SELECTOR],
        maxSpendWei: "5000000000",
        spentWei: "0",
      },
    },
    onInteractiveFallback: (item) => {
      fallbackEvents.push(item);
      fallbackQueue.enqueue({
        ...item,
        id: `${item.ruleId ?? "fb"}-${fallbackEvents.length}`,
      });
    },
    intentRouter: {
      executeCrossWalletTrade: async (req) => {
        routedTrades.push(req);
        return {
          mode: "CROSS_WALLET_INTENT_SETTLEMENT",
          receipt: { txHash: `0x${"11".repeat(32)}` },
        };
      },
    },
  });

  const rules = [
    {
      id: "rule-in-scope",
      enabled: true,
      windowBucket: "win-1",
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
      id: "rule-over-cap",
      enabled: true,
      windowBucket: "win-1",
      sourceSessionId: "sess-scoped",
      destinationSessionId: "sess-dest",
      sourceChainId: 8453,
      destinationChainId: 42161,
      inputToken: USDC_BASE,
      outputToken: WETH_ARB,
      data: SWAP_SELECTOR + "00".repeat(16),
      amountInWei: "9000000000",
      minAmountOutWei: "3000000000000000000",
    },
    {
      id: "rule-unattended-disabled",
      enabled: true,
      windowBucket: "win-2",
      sourceSessionId: "sess-no-auto",
      destinationSessionId: "sess-dest",
      sourceChainId: 8453,
      destinationChainId: 42161,
      inputToken: USDC_BASE,
      outputToken: WETH_ARB,
      data: SWAP_SELECTOR + "00".repeat(16),
      amountInWei: "500000000",
      minAmountOutWei: "200000000000000000",
    },
  ];

  const result = await runner.runTick({ rules, tickId: "tick-scope-1" });

  assert.equal(result.outcomes[0].status, "EXECUTED_UNATTENDED");
  assert.equal(result.outcomes[1].status, "PENDING_INTERACTIVE_APPROVAL");
  assert.equal(result.outcomes[2].status, "PENDING_INTERACTIVE_APPROVAL");
  assert.equal(routedTrades.length, 1);
  assert.equal(fallbackEvents.length, 2);

  const pending = fallbackQueue.listPending();
  assert.ok(pending.length >= 1);
});
