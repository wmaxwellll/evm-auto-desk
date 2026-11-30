import test from "node:test";
import assert from "node:assert/strict";

import {
  createRuleBuilderController,
  validateRuleDraft,
  serializeRuleForUi,
} from "../../src/ui/ruleBuilderController.js";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_ARB = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";

test("validateRuleDraft and serializeRuleForUi validate and format cross-wallet rules", () => {
  const invalid = validateRuleDraft({
    name: "",
    sourceSessionId: "",
    destinationSessionId: "",
    inputToken: "bad",
    outputToken: WETH_ARB,
    amountInWei: "0",
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 4);

  const serialized = serializeRuleForUi({
    name: "Base USDC to Arb WETH",
    sourceSessionId: "sess-a",
    destinationSessionId: "sess-b",
    sourceChainId: 8453,
    destinationChainId: 42161,
    inputToken: USDC_BASE,
    outputToken: WETH_ARB,
    amountInWei: "1000000000",
    minAmountOutWei: "400000000000000000",
    requireUnattended: true,
  });

  assert.equal(serialized.validation.valid, true);
  assert.equal(serialized.crossChain, true);
  assert.equal(serialized.executionPolicy, "UNATTENDED_ONLY");
});

test("createRuleBuilderController supports dryRun, toggle, and live intentRouter dispatch", async () => {
  const dispatched = [];
  const controller = createRuleBuilderController({
    intentRouter: {
      executeCrossWalletTrade: async (req) => {
        dispatched.push(req);
        return { mode: "CROSS_WALLET_INTENT_SETTLEMENT", receipt: { txHash: "0x" + "55".repeat(32) } };
      },
    },
  });

  const saved = controller.saveDraft({
    name: "Rebalance Base to Arbitrum",
    sourceSessionId: "sess-1",
    destinationSessionId: "sess-2",
    sourceChainId: 8453,
    destinationChainId: 42161,
    inputToken: USDC_BASE,
    outputToken: WETH_ARB,
    amountInWei: "250000000",
    minAmountOutWei: "100000000000000000",
  });

  const preview = await controller.triggerRule(saved.id, { dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(dispatched.length, 0);

  const live = await controller.triggerRule(saved.id, { nowMs: 1_700_000_000_000 });
  assert.equal(live.receipt.txHash, "0x" + "55".repeat(32));
  assert.equal(dispatched.length, 1);

  controller.setRuleEnabled(saved.id, false);
  await assert.rejects(() => controller.triggerRule(saved.id), /disabled/);
});
