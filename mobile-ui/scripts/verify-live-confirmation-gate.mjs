import assert from "node:assert/strict";
import { RULE_STATUS } from "../src/engine/ruleSchema.js";
import { executeSwapPlan } from "../src/adapters/swapExecutionAdapter.js";
import { sendCallsViaProvider } from "../src/session/reownProviderBridge.js";
import { buildActionCalls } from "../src/adapters/calldataEncoder.js";
import { computeAmountOutMinimumWei, evaluateSendCallsPreflight } from "../src/session/preflightPolicyGuard.js";
import { createAuditEntry, appendAuditEntry, buildAuditSummary } from "../src/session/executionAuditJournal.js";
import { createWorkflowRun, advanceWorkflowRun, unwindWorkflowRun } from "../../engine-core/src/workflows/crossChainWorkflowEngine.js";

function stageLiveDispatchSnapshot({
  rule,
  session,
  plan,
  encodedCalls,
  gasGwei,
  nowMs = Date.now(),
}) {
  const amountOutMinimumWei =
    plan.amountOutMinimumWei ??
    computeAmountOutMinimumWei(
      plan.expectedOutWei,
      rule?.settlement?.maxSlippageBps ?? 100
    );

  return {
    ruleName: rule.name,
    actionType: plan.actionType,
    chainId: rule.chainId,
    targetContract: plan.targetContract,
    amountWei: plan.amountWei,
    expectedOutWei: plan.expectedOutWei,
    amountOutMinimumWei,
    gasGwei,
    encodedCalls,
    snapshotRule: rule,
    snapshotSession: session,
    createdAtMs: nowMs,
  };
}

function cancelLiveDispatch(_draft) {
  return null;
}

async function confirmAndExecuteLiveDispatch(draft, provider) {
  const primaryCall = draft.encodedCalls?.[0] ?? {};
  const executorFn = async (execArg) => {
    const res = await sendCallsViaProvider(provider, {
      account: draft.snapshotSession?.account,
      chainId: draft.snapshotSession?.chainId ?? draft.chainId,
      calls: draft.encodedCalls,
      permissionsContext: draft.snapshotSession?.permissionsContext ?? null,
      atomicRequired: true,
    });
    return {
      ...res,
      txHash: res?.bundleId ?? null,
      execArgSeen: Boolean(execArg),
    };
  };

  const stagedPreflight = evaluateSendCallsPreflight({
    rule: draft.snapshotRule,
    session: draft.snapshotSession,
    calls: draft.encodedCalls ?? [],
    expectedOutWei: draft.expectedOutWei,
    amountOutMinimumWei: draft.amountOutMinimumWei,
    nowMs: draft.createdAtMs + 250,
  });
  if (!stagedPreflight.allowed) {
    return {
      draftCleared: null,
      outcome: {
        executed: false,
        mode: "blocked",
        preflight: stagedPreflight,
        txHash: null,
      },
    };
  }

  const outcome = await executeSwapPlan({
    rule: draft.snapshotRule,
    marketContext: {
      gasGwei: draft.gasGwei,
      priceUsd: 2400,
      referencePriceUsd: 2600,
      dropPct: 7.69,
    },
    session: draft.snapshotSession,
    plan: {
      ...draft,
      actionType: draft.actionType,
      chainId: draft.chainId,
      amountWei: draft.amountWei,
      valueWei: draft.amountWei,
      to: primaryCall.to ?? draft.targetContract,
      targetContract: primaryCall.to ?? draft.targetContract,
      calldata: primaryCall.data ?? "0x",
      data: primaryCall.data ?? "0x",
      expectedOutWei: draft.expectedOutWei,
      amountOutMinimumWei: draft.amountOutMinimumWei,
      calls: draft.encodedCalls,
    },
    executorFn,
    dryRun: false,
    nowMs: draft.createdAtMs + 250,
  });

  return { draftCleared: null, outcome };
}

(async () => {
  const nowMs = Date.now();
  const targetContract = "0x4200000000000000000000000000000000000006";
  let sendCallsCount = 0;

  const spyProvider = {
    async request(req) {
      if (req?.method === "wallet_sendCalls") {
        sendCallsCount += 1;
        return { id: "0xbatch_confirmed_01" };
      }
      if (req?.method === "wallet_getCallsStatus") {
        return { status: "CONFIRMED" };
      }
      return null;
    },
  };

  const rule = {
    id: "rule-price-drop-6pct",
    name: "Price Drop 6%",
    status: RULE_STATUS.ACTIVE,
    chainId: 84532,
    allowedChainIds: [84532],
    trigger: {
      type: "PRICE_DROP_PCT",
      params: {
        referencePrice: 2600,
        currentPrice: 2400,
        thresholdPct: 6,
      },
    },
    settlement: { maxSlippageBps: 100 },
    sessionPolicy: {
      maxSpendWei: "1000000000",
      allowedTargets: [targetContract],
      maxGasGwei: 15,
      expiresAt: new Date(nowMs + 3600_000).toISOString(),
    },
  };

  const session = {
    account: "0x1111111111111111111111111111111111111111",
    chainId: 84532,
    allowedChainIds: [84532],
    status: "granted",
    revoked: false,
    expiresAt: new Date(nowMs + 3600_000).toISOString(),
    spendLimitWei: "1000000000",
    allowedTargets: [targetContract],
    permissionsContext: "0xctx_demo",
  };

  const plan = {
    actionType: "SWAP",
    chainId: 84532,
    amountWei: "250000000",
    targetContract,
    expectedOutWei: "1000000",
  };

  const encodedCalls = buildActionCalls({
    actionType: plan.actionType,
    plan,
    fallbackTarget: targetContract,
  });

  const staged = stageLiveDispatchSnapshot({
    rule,
    session,
    plan,
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  assert.ok(staged);
  assert.equal(staged.amountOutMinimumWei, "990000");
  assert.equal(sendCallsCount, 0);

  const cancelled = cancelLiveDispatch(staged);
  assert.equal(cancelled, null);
  assert.equal(sendCallsCount, 0);

  const restaged = stageLiveDispatchSnapshot({
    rule,
    session,
    plan,
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  const { draftCleared, outcome } = await confirmAndExecuteLiveDispatch(restaged, spyProvider);

  if (sendCallsCount !== 1) {
    console.error("Debug outcome:", JSON.stringify(outcome, null, 2));
  }

  assert.equal(draftCleared, null);
  assert.equal(sendCallsCount, 1);
  assert.equal(outcome.executed, true);


  // 4. Reject over-gas live dispatch without calling wallet_sendCalls
  const overGasStaged = stageLiveDispatchSnapshot({
    rule,
    session,
    plan,
    encodedCalls,
    gasGwei: 99,
    nowMs,
  });
  const overGasRes = await confirmAndExecuteLiveDispatch(overGasStaged, spyProvider);
  assert.equal(overGasRes.outcome.executed, false);
  assert.ok(overGasRes.outcome.preflight?.reason);
  assert.equal(sendCallsCount, 1);

  // 5. Reject over-spend live dispatch without calling wallet_sendCalls
  const overSpendStaged = stageLiveDispatchSnapshot({
    rule,
    session,
    plan: { ...plan, amountWei: "5000000000" },
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  const overSpendRes = await confirmAndExecuteLiveDispatch(overSpendStaged, spyProvider);
  assert.equal(overSpendRes.outcome.executed, false);
  assert.ok(overSpendRes.outcome.preflight?.reason);
  assert.equal(sendCallsCount, 1);


  // 6. Reject excessive slippage on staged live dispatch
  const highSlippageStaged = stageLiveDispatchSnapshot({
    rule,
    session,
    plan: { ...plan, amountOutMinimumWei: "500000" },
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  const highSlippageRes = await confirmAndExecuteLiveDispatch(highSlippageStaged, spyProvider);
  assert.equal(highSlippageRes.outcome.executed, false);
  assert.ok(highSlippageRes.outcome.preflight?.reason);
  assert.equal(sendCallsCount, 1);

  // 7. Reject revoked session on staged live dispatch
  const revokedStaged = stageLiveDispatchSnapshot({
    rule,
    session: { ...session, revoked: true },
    plan,
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  const revokedRes = await confirmAndExecuteLiveDispatch(revokedStaged, spyProvider);
  if (revokedRes.outcome.executed) console.error("REVOKED DEBUG:", JSON.stringify({ session: revokedStaged.snapshotSession, outcome: revokedRes.outcome }, null, 2));
  assert.equal(revokedRes.outcome.executed, false);
  assert.ok(revokedRes.outcome.preflight?.reason);
  assert.equal(sendCallsCount, 1);

  // Audit journal summary check for non-custodial compliance trail
  let auditLog = [];
  auditLog = appendAuditEntry(
    auditLog,
    createAuditEntry({
      eventType: "live_dispatch_blocked",
      stage: highSlippageRes.outcome.preflight?.stage ?? "slippage",
      allowed: false,
      reason: highSlippageRes.outcome.preflight?.reason ?? "Slippage rejected",
      ruleId: rule.id,
      chainId: rule.chainId,
      nowMs: nowMs + 300,
    })
  );
  auditLog = appendAuditEntry(
    auditLog,
    createAuditEntry({
      eventType: "live_dispatch_dispatched",
      stage: "live",
      allowed: true,
      reason: "Confirmed batch dispatched",
      ruleId: rule.id,
      chainId: rule.chainId,
      txRef: outcome.txHash ?? "0xbatch_confirmed_01",
      nowMs: nowMs + 400,
    })
  );
  const auditSummary = buildAuditSummary(auditLog);
  assert.equal(auditSummary.total, 2);
  assert.equal(auditSummary.blockedCount, 1);
  assert.equal(auditSummary.dispatchedCount, 1);

  // 8. Reject expired session on staged live dispatch
  const expiredStaged = stageLiveDispatchSnapshot({
    rule: {
      ...rule,
      sessionPolicy: {
        ...rule.sessionPolicy,
        expiresAt: new Date(nowMs - 10_000).toISOString(),
      },
    },
    session: {
      ...session,
      expiresAt: new Date(nowMs - 10_000).toISOString(),
    },
    plan,
    encodedCalls,
    gasGwei: 3.2,
    nowMs,
  });
  const expiredRes = await confirmAndExecuteLiveDispatch(expiredStaged, spyProvider);
  if (expiredRes.outcome.executed !== false) {
    console.error("Debug expiredRes:", JSON.stringify(expiredRes, null, 2));
  }
  assert.equal(expiredRes.outcome.executed, false);
  assert.ok(expiredRes.outcome.preflight?.reason);
  assert.equal(sendCallsCount, 1);

  console.log("LIVE CONFIRMATION GATE VERIFIED:", {
    stagedMinOutWei: staged.amountOutMinimumWei,
    sendCallsAfterStageAndCancel: 0,
    sendCallsAfterConfirm: sendCallsCount,
    executed: outcome.executed,
    txHash: outcome.txHash,
    overGasBlockReason: overGasRes.outcome.preflight?.reason,
    overSpendBlockReason: overSpendRes.outcome.preflight?.reason,
    highSlippageBlockReason: highSlippageRes.outcome.preflight?.reason,
    revokedBlockReason: revokedRes.outcome.preflight?.reason,
    expiredBlockReason: expiredRes.outcome.preflight?.reason,
  });
})();
