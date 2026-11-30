import {
  buildPermissionRequest,
  isSessionExpired,
  revokeSessionPermission,
  validateSessionPermission,
} from "../src/session/sessionKeyClient.js";
import { RULE_STATUS, createRule } from "../src/engine/ruleSchema.js";
import { executeSwapPlan } from "../src/adapters/swapExecutionAdapter.js";
import { buildActionCalls } from "../src/adapters/calldataEncoder.js";

const acct = "0x1111111111111111111111111111111111111111";
const target = "0x4200000000000000000000000000000000000006";

const rule = {
  ...createRule({
    id: "base-sepolia-eth-drop-6pct",
    name: "Base Sepolia ETH Drop 6% Guard",
    chainId: 84532,
    triggerType: "PRICE_DROP_PCT",
    params: { referencePrice: 3200, currentPrice: 2980, thresholdPct: 6 },
    actionType: "SWAP",
    actionParams: {},
    sessionPolicy: { maxGasGwei: 15 },
  }),
  status: RULE_STATUS.ACTIVE,
};

const expiredSession = buildPermissionRequest({
  account: acct,
  chainId: 84532,
  rule: { sessionPolicy: { expiresAt: new Date(Date.now() - 5000).toISOString() } },
});
if (!isSessionExpired(expiredSession) || validateSessionPermission(expiredSession).valid) {
  throw new Error("Expected expired session to be invalid");
}

const activeSession = {
  ...buildPermissionRequest({
    account: acct,
    chainId: 84532,
    rule: {
      id: rule.id,
      sessionPolicy: {
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        maxSpendWei: "1000000000",
        allowedTargets: [target],
      },
    },
  }),
  spendLimitWei: "1000000000",
};

const calls = buildActionCalls({
  actionType: "SWAP",
  plan: { amountWei: "250000000", targetContract: target },
  fallbackTarget: target,
});

const okDryRun = await executeSwapPlan({
  rule,
  marketContext: { gasGwei: 4 },
  session: activeSession,
  plan: { amountWei: "250000000", targetContract: calls[0].to, calldata: calls[0].data },
  dryRun: true,
});
if (!okDryRun.preflight.allowed) {
  throw new Error(`Expected dry run allowed, got: ${okDryRun.preflight.reason}`);
}

const revoked = await revokeSessionPermission(activeSession);
const blockedAfterRevoke = await executeSwapPlan({
  rule,
  marketContext: { gasGwei: 4 },
  session: revoked,
  plan: { amountWei: "250000000", targetContract: calls[0].to, calldata: calls[0].data },
  dryRun: true,
});
if (blockedAfterRevoke.preflight.allowed) {
  throw new Error("Expected revoked session to block execution");
}

console.log("OK: expired check, active dry-run preflight, and post-revoke block all passed.");
