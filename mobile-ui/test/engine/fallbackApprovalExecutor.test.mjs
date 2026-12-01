import test from "node:test";
import assert from "node:assert/strict";
import { createDeckStateController } from "../../src/session/deckStateController.js";
import { createSessionTopUpExecutionGuard } from "../../src/session/sessionTopUpExecutionGuard.js";
import { createScopedTopUpExecutor } from "../../src/chain/scopedTopUpExecutor.js";
import { createFallbackApprovalExecutor } from "../../src/session/fallbackApprovalExecutor.js";

test("fallbackApprovalExecutor approves queued fallback item and executes through scopedTopUpExecutor", async () => {
  const routerAddr = "0x7777777777777777777777777777777777777777";
  const deckState = createDeckStateController({
    autoPersist: false,
    initialState: {
      paused: false,
      maxTokenSlots: 2,
      rules: [],
      fallbackQueue: [
        {
          id: "fb-approve-1",
          ruleId: "gas-base",
          chainId: 8453,
          asset: "USDC",
          amountRaw: "15000000",
          target: routerAddr,
          selector: "0xa9059cbb",
          reason: "SESSION_EXPIRED",
        },
      ],
    },
  });

  // For interactive fallback approval, session is refreshed/active
  const activeSession = {
    id: "sess-interactive",
    allowedChains: [8453],
    allowedTargets: [routerAddr],
    allowedSelectors: ["0xa9059cbb"],
    spendCapRaw: "100000000",
    spentRaw: "0",
    expiresAtMs: 900_000,
    revoked: false,
  };

  const guard = createSessionTopUpExecutionGuard({
    deckState,
    getSession: () => activeSession,
    getChainCapabilities: () => ({ 8453: { eip7702Supported: true, erc7579Enabled: true } }),
    executeTopUp: async () => ({ guarded: true }),
  });

  const scopedExecutor = createScopedTopUpExecutor({
    guard,
    preferredMode: "REOWN_WALLETCONNECT",
    reownTransport: {
      sendTransaction: async (item) => ({ txHash: `0xapproved_${item.ruleId}` }),
    },
  });

  const approvalExecutor = createFallbackApprovalExecutor({
    deckState,
    scopedExecutor,
  });

  const missingRes = await approvalExecutor.approveAndExecute("does-not-exist", { nowMs: 200_000 });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.error, "FALLBACK_ITEM_NOT_FOUND");

  const res = await approvalExecutor.approveAndExecute("fb-approve-1", {
    note: "manual walletconnect sign-off",
    nowMs: 205_000,
  });

  assert.equal(res.ok, true);
  assert.equal(res.itemId, "fb-approve-1");
  assert.equal(res.decision.action, "APPROVED");
  assert.equal(res.execution.submitted, true);
  assert.equal(res.execution.transport, "REOWN_WALLETCONNECT");
  assert.equal(res.execution.txHash, "0xapproved_gas-base");
  assert.equal(deckState.getState().fallbackQueue.length, 0);
});
