import test from "node:test";
import assert from "node:assert/strict";
import { createTokenTopUpRule } from "../../src/session/tokenTopUpRule.js";
import { buildRuleDiagnostic } from "../../src/session/topUpDiagnostics.js";

test("buildRuleDiagnostic reports cooldown remaining, hold timing, and spend headroom accurately", () => {
  const rule = createTokenTopUpRule({
    id: "diag-eth-base",
    walletId: "wallet-pro",
    chainId: 8453,
    tokenAddress: "NATIVE",
    minBalanceRaw: "1000",
    topUpAmountRaw: "200",
    maxWindowSpendRaw: "1000",
    maxHoldMs: 60_000,
    cooldownMs: 25_000,
    maxHoldManual: true,
    cooldownManual: true,
    enabled: true,
    loopEnabled: true,
    maxLoops: 10,
    maxTotalLoopSpendRaw: "2000",
  });

  const diag = buildRuleDiagnostic(rule, {
    currentBalanceRaw: "250",
    spentInWindowRaw: "400",
    completedLoops: 2,
    totalLoopSpendRaw: "400",
    heldSinceMs: 10_000,
    lastTopUpAtMs: 15_000,
    nowMs: 25_000,
    allowedChainIds: [8453],
  });

  assert.equal(diag.allowed, false);
  assert.ok(diag.reasons.includes("TOP_UP_COOLDOWN_ACTIVE"));
  assert.equal(diag.cooldownRemainingMs, 15_000);
  assert.equal(diag.holdElapsedMs, 15_000);
  assert.equal(diag.holdRemainingMs, 45_000);
  assert.equal(diag.windowRemainingRaw, "600");
  assert.equal(diag.loopSpendRemainingRaw, "1600");
});
