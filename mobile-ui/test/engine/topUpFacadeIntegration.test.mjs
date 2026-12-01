import test from "node:test";
import assert from "node:assert/strict";
import { createTopUpFacadeBinding } from "../../src/session/topUpFacadeIntegration.js";

test("createTopUpFacadeBinding manages rules, manual timing, slot limits, and UI view slice", () => {
  const binding = createTopUpFacadeBinding({ maxTokenSlots: 2 });

  binding.upsertRule({
    id: "topup-gas-base",
    walletId: "wallet-1",
    chainId: 8453,
    tokenAddress: "NATIVE",
    minBalanceRaw: "500",
    topUpAmountRaw: "200",
    cooldownMs: 5_000,
    cooldownManual: true,
    enabled: true,
    loopEnabled: false,
  });

  binding.upsertRule({
    id: "topup-usdc-op",
    walletId: "wallet-1",
    chainId: 10,
    tokenAddress: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    minBalanceRaw: "1000",
    topUpAmountRaw: "250",
    enabled: true,
    loopEnabled: true,
    maxLoops: 3,
  });

  const plan = binding.runTickPlan({
    nowMs: 20_000,
    allowedChainIds: [8453, 10],
    contextsByRuleId: {
      "topup-gas-base": { currentBalanceRaw: "100", lastTopUpAtMs: 10_000 },
      "topup-usdc-op": { currentBalanceRaw: "200", lastTopUpAtMs: 0 },
    },
    prioritiesByRuleId: {
      "topup-gas-base": 5,
      "topup-usdc-op": 8,
    },
  });

  assert.equal(plan.selected.length, 2);
  assert.equal(plan.selected[0].ruleId, "topup-usdc-op");

  const uiSlice = binding.getUiSlice({ walletId: "wallet-1" });
  assert.equal(uiSlice.maxTokenSlots, 2);
  assert.equal(uiSlice.rules.length, 2);
  assert.equal(uiSlice.lastPlan.selected.length, 2);
});
