import test from "node:test";
import assert from "node:assert/strict";
import { createTopUpAndSlotsController } from "../../src/session/topUpAndSlotsFacade.js";

test("topUpAndSlotsController toggles rules on/off across wallets/chains/tokens and enforces concurrency slots", () => {
  const ctrl = createTopUpAndSlotsController({ maxTokenSlots: 2 });

  ctrl.upsertRule({
    id: "gas-base",
    walletId: "wallet-alpha",
    chainId: 8453,
    tokenAddress: "NATIVE",
    minBalanceRaw: "500",
    topUpAmountRaw: "200",
    enabled: true,
    loopEnabled: false,
  });

  ctrl.upsertRule({
    id: "usdc-arb",
    walletId: "wallet-alpha",
    chainId: 42161,
    tokenAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    minBalanceRaw: "500",
    topUpAmountRaw: "200",
    enabled: true,
    loopEnabled: true,
    maxLoops: 3,
  });

  ctrl.upsertRule({
    id: "eth-op",
    walletId: "wallet-beta",
    chainId: 10,
    tokenAddress: "NATIVE",
    minBalanceRaw: "500",
    topUpAmountRaw: "200",
    enabled: true,
  });

  const plan = ctrl.planTickSlots({
    nowMs: 10_000,
    allowedChainIds: [8453, 42161, 10],
    contextsByRuleId: {
      "gas-base": { currentBalanceRaw: "100" },
      "usdc-arb": { currentBalanceRaw: "100" },
      "eth-op": { currentBalanceRaw: "100" },
    },
    prioritiesByRuleId: {
      "gas-base": 2,
      "usdc-arb": 10,
      "eth-op": 5,
    },
  });

  assert.equal(plan.maxTokenSlots, 2);
  assert.equal(plan.selected.length, 2);
  assert.equal(plan.selected[0].ruleId, "usdc-arb");
  assert.equal(plan.selected[1].ruleId, "eth-op");

  // Turn gas-base off and verify evaluation blocks with RULE_DISABLED
  const toggled = ctrl.setRuleEnabled("gas-base", false);
  assert.equal(toggled.ok, true);
  assert.equal(toggled.rule.enabled, false);

  const evalOff = ctrl.evaluateSingle("gas-base", {
    currentBalanceRaw: "100",
    allowedChainIds: [8453],
  });
  assert.equal(evalOff.allowed, false);
  assert.ok(evalOff.reasons.includes("RULE_DISABLED"));
});
