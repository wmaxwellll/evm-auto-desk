import test from "node:test";
import assert from "node:assert/strict";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createSessionTopUpExecutionGuard } from "../../src/session/sessionTopUpExecutionGuard.js";

test("sessionTopUpExecutionGuard executes in-scope top-ups and routes out-of-scope items to fallbackQueue", async () => {
  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: { paused: false, maxTokenSlots: 2, rules: [], fallbackQueue: [] },
  });

  const targetRouter = "0x4444444444444444444444444444444444444444";
  const validSession = {
    id: "sess-base-1",
    allowedChains: [8453, 42161],
    allowedTargets: [targetRouter],
    allowedSelectors: ["0xa9059cbb"],
    spendCapRaw: "50000000", // 50 USDC
    spentRaw: "10000000", // 10 USDC used -> 40 USDC remaining
    expiresAtMs: 200_000,
    revoked: false,
  };

  const chainCaps = {
    8453: { eip7702Supported: true, erc7579Enabled: true },
    10: { eip7702Supported: false, erc7579Enabled: true },
  };

  let execCount = 0;
  const guard = createSessionTopUpExecutionGuard({
    deckState,
    getSession: () => validSession,
    getChainCapabilities: () => chainCaps,
    executeTopUp: async (item) => {
      execCount += 1;
      return { txHash: `0xtx-${item.ruleId}` };
    },
  });

  // 1. Valid in-scope top-up (25 USDC <= 40 USDC remaining) -> executes
  const okRes = await guard.guardAndExecute(
    {
      ruleId: "r-ok",
      chainId: 8453,
      asset: "USDC",
      target: targetRouter,
      selector: "0xa9059cbb",
      amountRaw: "25000000",
    },
    { nowMs: 100_000 },
  );
  assert.equal(okRes.executed, true);
  assert.equal(okRes.routedToFallback, false);
  assert.equal(execCount, 1);

  // 2. Exceeds remaining spend cap (45 USDC > 40 USDC remaining) -> fallback queue
  const capRes = await guard.guardAndExecute(
    {
      ruleId: "r-cap",
      chainId: 8453,
      asset: "USDC",
      target: targetRouter,
      selector: "0xa9059cbb",
      amountRaw: "45000000",
    },
    { nowMs: 101_000 },
  );
  assert.equal(capRes.executed, false);
  assert.equal(capRes.routedToFallback, true);
  assert.equal(capRes.reason, "SPEND_CAP_EXCEEDED");
  assert.equal(execCount, 1);

  // 3. Expired session -> fallback queue
  const expRes = await guard.guardAndExecute(
    {
      ruleId: "r-exp",
      chainId: 8453,
      asset: "USDC",
      target: targetRouter,
      selector: "0xa9059cbb",
      amountRaw: "5000000",
    },
    { nowMs: 250_000 },
  );
  assert.equal(expRes.executed, false);
  assert.equal(expRes.routedToFallback, true);
  assert.equal(expRes.reason, "SESSION_EXPIRED");

  assert.equal(deckState.getState().fallbackQueue.length, 2);
});
