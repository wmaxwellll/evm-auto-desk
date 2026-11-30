import { selectActiveSessionForExecution } from "../session/multiWalletSessionClient.js";
import { createAuditEntry, appendAuditEntry } from "../session/executionAuditJournal.js";

function toBigIntWei(val) {
  if (val === null || val === undefined || val === "") return 0n;
  return BigInt(String(val));
}

export function buildMultiWalletBatchPlan({
  batchId = null,
  ruleId = "multi-wallet-batch",
  sessionRegistry = [],
  actions = [],
  maxBatchSpendWei = null,
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  const walletSpendMap = new Map();
  let cumulativeBatchSpendWei = 0n;
  const batchCapWei =
    maxBatchSpendWei !== null && maxBatchSpendWei !== undefined && maxBatchSpendWei !== ""
      ? toBigIntWei(maxBatchSpendWei)
      : null;
  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const plannedItems = [];
  const blockedItems = [];

  for (let i = 0; i < (Array.isArray(actions) ? actions.length : 0); i++) {
    const action = actions[i] || {};
    const stepSpendWei = toBigIntWei(action.valueWei ?? action.amountWei ?? "0");
    const preferredWalletId = action.walletId || null;
    const preferredAccount = action.account || null;
    const chainId = action.chainId != null ? Number(action.chainId) : null;
    const targetContract = action.to || action.targetContract || null;

    const match = selectActiveSessionForExecution(sessionRegistry, {
      walletId: preferredWalletId,
      account: preferredAccount,
      chainId,
      targetContract,
      amountWei: "0",
      nowMs,
    });

    if (!match.matched || !match.session) {
      const reason = match.reason || "no_matching_active_session";
      blockedItems.push({
        index: i,
        kind: action.kind || "BATCH_ACTION",
        walletId: preferredWalletId,
        account: preferredAccount,
        chainId,
        targetContract,
        valueWei: stepSpendWei.toString(),
        reason,
      });
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "batch_item_blocked",
          stage: "multi_wallet_batch",
          allowed: false,
          reason,
          ruleId,
          chainId: chainId ?? 0,
          metadata: { batchId, actionIndex: i, walletId: preferredWalletId, targetContract },
          nowMs,
        })
      );
      continue;
    }

    const session = match.session;
    const sessionCapWei = toBigIntWei(session.spendLimitWei ?? "0");
    const priorSpendWei = walletSpendMap.get(session.id) ?? 0n;
    const nextSpendWei = priorSpendWei + stepSpendWei;

    if (sessionCapWei > 0n && nextSpendWei > sessionCapWei) {
      const reason = `batch_spend_${nextSpendWei.toString()}_exceeds_session_cap_${sessionCapWei.toString()}`;
      blockedItems.push({
        index: i,
        kind: action.kind || "BATCH_ACTION",
        walletId: session.walletId,
        account: session.account,
        sessionId: session.id,
        chainId: chainId ?? session.chainId,
        targetContract,
        valueWei: stepSpendWei.toString(),
        reason,
      });
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "batch_item_blocked",
          stage: "multi_wallet_batch",
          allowed: false,
          reason,
          ruleId,
          chainId: chainId ?? session.chainId,
          metadata: { batchId, actionIndex: i, sessionId: session.id, priorSpendWei: priorSpendWei.toString() },
          nowMs,
        })
      );
      continue;
    }

    const nextBatchSpendWei = cumulativeBatchSpendWei + stepSpendWei;
    if (batchCapWei !== null && batchCapWei >= 0n && nextBatchSpendWei > batchCapWei) {
      const reason = `cumulative_batch_spend_${nextBatchSpendWei.toString()}_exceeds_batch_cap_${batchCapWei.toString()}`;
      blockedItems.push({
        index: i,
        kind: action.kind || "BATCH_ACTION",
        walletId: session.walletId,
        account: session.account,
        sessionId: session.id,
        chainId: chainId ?? session.chainId,
        targetContract,
        valueWei: stepSpendWei.toString(),
        reason,
      });
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "batch_item_blocked",
          stage: "multi_wallet_batch",
          allowed: false,
          reason,
          ruleId,
          chainId: chainId ?? session.chainId,
          metadata: {
            batchId,
            actionIndex: i,
            sessionId: session.id,
            cumulativeBatchSpendWei: cumulativeBatchSpendWei.toString(),
            maxBatchSpendWei: batchCapWei.toString(),
          },
          nowMs,
        })
      );
      continue;
    }

    walletSpendMap.set(session.id, nextSpendWei);
    cumulativeBatchSpendWei = nextBatchSpendWei;

    plannedItems.push({
      index: plannedItems.length,
      sourceActionIndex: i,
      kind: action.kind || "BATCH_ACTION",
      walletId: session.walletId,
      providerName: session.providerName,
      account: session.account,
      sessionId: session.id,
      chainId: Number(chainId ?? session.chainId),
      to: targetContract || "",
      valueWei: stepSpendWei.toString(),
      data: action.data || "0x",
      cumulativeWalletSpendWei: nextSpendWei.toString(),
      status: "ready",
    });
  }

  const walletSummaries = Array.from(walletSpendMap.entries()).map(([sessionId, totalWei]) => ({
    sessionId,
    totalSpendWei: totalWei.toString(),
  }));

  const ready = plannedItems.length > 0 && blockedItems.length === 0;

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: ready ? "batch_plan_ready" : "batch_plan_partial_or_blocked",
      stage: "multi_wallet_batch",
      allowed: ready,
      reason: `Planned ${plannedItems.length} item(s), blocked ${blockedItems.length} item(s)`,
      ruleId,
      chainId: plannedItems[0]?.chainId ?? 0,
      metadata: {
        batchId,
        plannedCount: plannedItems.length,
        blockedCount: blockedItems.length,
        walletsUsed: walletSummaries.length,
        totalBatchSpendWei: cumulativeBatchSpendWei.toString(),
        maxBatchSpendWei: batchCapWei !== null ? batchCapWei.toString() : null,
      },
      nowMs,
    })
  );

  return {
    batchId: batchId || `batch-${nowMs}`,
    ruleId,
    ready,
    plannedItems,
    blockedItems,
    walletSummaries,
    totalBatchSpendWei: cumulativeBatchSpendWei.toString(),
    maxBatchSpendWei: batchCapWei !== null ? batchCapWei.toString() : null,
    auditEntries: nextAudit,
  };
}
