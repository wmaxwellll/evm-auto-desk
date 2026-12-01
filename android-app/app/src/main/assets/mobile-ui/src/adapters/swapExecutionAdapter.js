import { evaluateRule } from "../engine/ruleEvaluator.js";
import { validateSessionPermission } from "../session/sessionKeyClient.js";
import { computeImpliedSlippageBps } from "../session/preflightPolicyGuard.js";
import { createAuditEntry, appendAuditEntry } from "../session/executionAuditJournal.js";

function parseNonNegativeBigInt(raw, label) {
  if (raw === null || raw === undefined || raw === "") {
    return 0n;
  }
  const value = BigInt(String(raw));
  if (value < 0n) {
    throw new Error(`${label} cannot be negative`);
  }
  return value;
}

export function preflightExecution({
  rule,
  marketContext,
  session,
  amountWei = "0",
  targetContract = null,
  expectedOutWei = null,
  amountOutMinimumWei = null,
  maxSlippageBps = null,
  maxMarketAgeMs = 60000,
  nowMs = Date.now(),
}) {
  const marketUpdatedAtMs =
    marketContext?.updatedAtMs != null
      ? Number(marketContext.updatedAtMs)
      : marketContext?.timestampMs != null
        ? Number(marketContext.timestampMs)
        : null;

  if (
    marketUpdatedAtMs !== null &&
    Number.isFinite(marketUpdatedAtMs) &&
    Number.isFinite(Number(maxMarketAgeMs)) &&
    Number(maxMarketAgeMs) >= 0 &&
    nowMs - marketUpdatedAtMs > Number(maxMarketAgeMs)
  ) {
    return {
      allowed: false,
      stage: "market_staleness",
      reason: `Market telemetry age (${nowMs - marketUpdatedAtMs}ms) exceeds maxMarketAgeMs (${Number(maxMarketAgeMs)}ms)`,
    };
  }

  const ruleResult = evaluateRule(rule, marketContext, nowMs);
  if (!ruleResult.matched) {
    return {
      allowed: false,
      stage: "rule_evaluation",
      reason: ruleResult.reason,
      ruleResult,
    };
  }

  const sessionResult = validateSessionPermission(session, nowMs);
  if (!sessionResult.valid) {
    return {
      allowed: false,
      stage: "session_permission",
      reason: sessionResult.reason,
      ruleResult,
      sessionResult,
    };
  }

  if (
    rule?.chainId != null &&
    session?.chainId != null &&
    Number(rule.chainId) !== Number(session.chainId)
  ) {
    return {
      allowed: false,
      stage: "chain_mismatch",
      reason: `Rule chainId (${rule.chainId}) does not match session chainId (${session.chainId})`,
      ruleResult,
      sessionResult,
    };
  }

  const allowedTargets = Array.isArray(session?.allowedTargets)
    ? session.allowedTargets.map((addr) => String(addr).toLowerCase())
    : [];

  if (targetContract && allowedTargets.length > 0) {
    const normalizedTarget = String(targetContract).toLowerCase();
    if (!allowedTargets.includes(normalizedTarget)) {
      return {
        allowed: false,
        stage: "target_allowlist",
        reason: `Target contract ${targetContract} is not in session allowedTargets`,
        ruleResult,
        sessionResult,
      };
    }
  }

  const requestedSpend = parseNonNegativeBigInt(amountWei, "amountWei");
  const spendLimit = parseNonNegativeBigInt(session?.spendLimitWei, "spendLimitWei");

  if (spendLimit > 0n && requestedSpend > spendLimit) {
    return {
      allowed: false,
      stage: "spend_cap",
      reason: `Requested amount (${requestedSpend.toString()} wei) exceeds session spendLimitWei (${spendLimit.toString()} wei)`,
      ruleResult,
      sessionResult,
    };
  }

  const effectiveMaxSlippageBps =
    maxSlippageBps != null
      ? Number(maxSlippageBps)
      : rule?.settlement?.maxSlippageBps != null
        ? Number(rule.settlement.maxSlippageBps)
        : session?.maxSlippageBps != null
          ? Number(session.maxSlippageBps)
          : null;

  const impliedSlippageBps = computeImpliedSlippageBps(expectedOutWei, amountOutMinimumWei);
  if (
    impliedSlippageBps !== null &&
    effectiveMaxSlippageBps !== null &&
    Number.isFinite(effectiveMaxSlippageBps) &&
    impliedSlippageBps > effectiveMaxSlippageBps
  ) {
    return {
      allowed: false,
      stage: "slippage",
      reason: `Implied slippage (${impliedSlippageBps} bps) exceeds maxSlippageBps (${effectiveMaxSlippageBps} bps)`,
      ruleResult,
      sessionResult,
    };
  }

  return {
    allowed: true,
    stage: "ready",
    reason: "Rule matched and session permission guards passed",
    ruleResult,
    sessionResult,
    normalizedAmountWei: requestedSpend.toString(),
  };
}

export async function executeSwapPlan({
  rule,
  marketContext,
  session,
  plan,
  executorFn = null,
  simulateFn = null,
  dryRun = true,
  maxMarketAgeMs = 60000,
  auditEntries = [],
  nowMs = Date.now(),
}) {
  const ruleId = rule?.id ?? rule?.ruleId ?? "unknown-rule";
  const chainId = Number(rule?.chainId ?? session?.chainId ?? 8453);
  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];

  const preflight = preflightExecution({
    rule,
    marketContext,
    session,
    amountWei: plan?.amountWei ?? "0",
    targetContract: plan?.targetContract ?? null,
    expectedOutWei: plan?.expectedOutWei ?? null,
    amountOutMinimumWei: plan?.amountOutMinimumWei ?? null,
    maxSlippageBps: plan?.maxSlippageBps ?? null,
    maxMarketAgeMs,
    nowMs,
  });

  if (!preflight.allowed) {
    nextAudit = appendAuditEntry(
      nextAudit,
      createAuditEntry({
        eventType: "swap_plan_blocked",
        stage: preflight.stage,
        allowed: false,
        reason: preflight.reason,
        ruleId,
        chainId,
        metadata: { amountWei: String(plan?.amountWei ?? "0"), targetContract: plan?.targetContract ?? null },
        nowMs,
      })
    );
    return {
      executed: false,
      mode: dryRun ? "dry_run" : "blocked",
      preflight,
      txHash: null,
      auditEntries: nextAudit,
    };
  }

  const executionPayload = {
    ruleId,
    chainId,
    account: session.account,
    sessionMode: session.mode,
    actionType: rule?.action?.type ?? plan?.actionType ?? "SWAP",
    amountWei: preflight.normalizedAmountWei,
    targetContract: plan?.targetContract ?? null,
    calldata: plan?.calldata ?? "0x",
    timestamp: new Date(nowMs).toISOString(),
  };

  if (typeof simulateFn === "function") {
    const sim = await simulateFn(executionPayload);
    if (!sim || sim.reverted || sim.ok === false) {
      const blockedPreflight = {
        ...preflight,
        allowed: false,
        stage: "simulation_revert",
        reason: sim?.revertReason || sim?.reason || "live_dispatch_simulation_failed",
      };
      nextAudit = appendAuditEntry(
        nextAudit,
        createAuditEntry({
          eventType: "swap_simulation_blocked",
          stage: "simulation_revert",
          allowed: false,
          reason: blockedPreflight.reason,
          ruleId,
          chainId,
          metadata: { amountWei: executionPayload.amountWei, targetContract: executionPayload.targetContract },
          nowMs,
        })
      );
      return {
        executed: false,
        mode: "blocked",
        preflight: blockedPreflight,
        txHash: null,
        auditEntries: nextAudit,
      };
    }
  }

  if (dryRun || typeof executorFn !== "function") {
    nextAudit = appendAuditEntry(
      nextAudit,
      createAuditEntry({
        eventType: "swap_plan_dry_run",
        stage: "dry_run",
        allowed: true,
        reason: preflight.reason,
        ruleId,
        chainId,
        metadata: { amountWei: executionPayload.amountWei, targetContract: executionPayload.targetContract },
        nowMs,
      })
    );
    return {
      executed: false,
      mode: "dry_run",
      preflight,
      payload: executionPayload,
      txHash: null,
      auditEntries: nextAudit,
    };
  }

  const result = await executorFn(executionPayload);
  const txHash = result?.txHash ?? result?.hash ?? null;

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: "swap_plan_dispatched",
      stage: "live",
      allowed: true,
      reason: "Live swap plan dispatched",
      ruleId,
      chainId,
      txRef: txHash,
      metadata: { amountWei: executionPayload.amountWei, targetContract: executionPayload.targetContract },
      nowMs,
    })
  );

  return {
    executed: true,
    mode: "live",
    preflight,
    payload: executionPayload,
    txHash,
    rawResult: result ?? null,
    auditEntries: nextAudit,
  };
}

export async function simulateCallOnRpc(rpcRequestFn, { from, to, valueHex = "0x0", data = "0x", blockTag = "latest" } = {}) {
  if (typeof rpcRequestFn !== "function") {
    return { reverted: true, revertReason: "rpc_request_fn_missing", raw: null };
  }
  try {
    const raw = await rpcRequestFn({
      method: "eth_call",
      params: [{ from, to, value: valueHex, data }, blockTag],
    });
    return { reverted: false, revertReason: null, raw };
  } catch (err) {
    return {
      reverted: true,
      revertReason: err?.shortMessage || err?.reason || err?.message || "eth_call_reverted",
      raw: null,
    };
  }
}
