import { createAuditEntry, appendAuditEntry } from "../session/executionAuditJournal.js";

const ERC20_TRANSFER_SELECTOR = "0xa9059cbb";

function encodeErc20TransferCalldata(recipient, amountWei) {
  const cleanRecipient = normalizeHex(recipient).replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(cleanRecipient)) {
    throw new Error(`Invalid recipient address for ERC-20 transfer calldata: ${recipient}`);
  }
  const amountBig = BigInt(String(amountWei ?? "0"));
  if (amountBig < 0n) {
    throw new Error(`Invalid negative amount for ERC-20 transfer calldata: ${amountWei}`);
  }
  const amountHex = amountBig.toString(16).padStart(64, "0");
  return ERC20_TRANSFER_SELECTOR + cleanRecipient.padStart(64, "0") + amountHex;
}

const APPROVE_SELECTOR = "0x095ea7b3";

function normalizeHex(val) {
  return typeof val === "string" ? val.trim().toLowerCase() : "";
}

function encodeApproveZeroCalldata(spender) {
  const cleanSpender = normalizeHex(spender).replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(cleanSpender)) {
    throw new Error(`Invalid spender address for revoke calldata: ${spender}`);
  }
  return APPROVE_SELECTOR + cleanSpender.padStart(64, "0") + "".padStart(64, "0");
}

export function evaluateDeadManSwitch({
  rule = {},
  lastActiveAtMs = null,
  idleThresholdMs = 90 * 24 * 60 * 60 * 1000,
  coldAddress = "",
  balances = [],
  nowMs = Date.now(),
} = {}) {
  const threshold = Number(
    rule?.idleThresholdMs ?? rule?.params?.idleThresholdMs ?? idleThresholdMs
  );
  const targetColdAddress = normalizeHex(
    rule?.coldAddress ?? rule?.params?.coldAddress ?? coldAddress
  );

  if (lastActiveAtMs === null || lastActiveAtMs === undefined || !Number.isFinite(Number(lastActiveAtMs))) {
    return {
      triggered: false,
      reason: "missing_last_active_timestamp",
      elapsedMs: null,
      thresholdMs: threshold,
      steps: [],
    };
  }

  const elapsedMs = Math.max(0, Number(nowMs) - Number(lastActiveAtMs));
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return {
      triggered: false,
      reason: "invalid_idle_threshold",
      elapsedMs,
      thresholdMs: threshold,
      steps: [],
    };
  }

  if (elapsedMs < threshold) {
    return {
      triggered: false,
      reason: `activity_within_window_${elapsedMs}ms_lt_${threshold}ms`,
      elapsedMs,
      thresholdMs: threshold,
      steps: [],
    };
  }

  if (!/^0x[0-9a-f]{40}$/.test(targetColdAddress)) {
    return {
      triggered: false,
      reason: "missing_or_invalid_cold_address",
      elapsedMs,
      thresholdMs: threshold,
      steps: [],
    };
  }

  const steps = (Array.isArray(balances) ? balances : [])
    .filter((b) => BigInt(String(b?.balanceWei ?? "0")) > 0n)
    .map((b, idx) => {
      const tokenAddr = b?.tokenAddress ? normalizeHex(b.tokenAddress) : "";
      const isErc20 = Boolean(tokenAddr);
      return {
        index: idx,
        kind: isErc20 ? "DEAD_MAN_ERC20_SWEEP" : "DEAD_MAN_NATIVE_SWEEP",
        chainId: Number(b?.chainId ?? rule?.chainId ?? 1),
        to: isErc20 ? tokenAddr : targetColdAddress,
        valueWei: isErc20 ? "0" : String(b.balanceWei),
        data: isErc20 ? encodeErc20TransferCalldata(targetColdAddress, b.balanceWei) : "0x",
        recipient: targetColdAddress,
        amountWei: String(b.balanceWei),
      };
    });

  return {
    triggered: true,
    reason: `dead_man_switch_triggered_after_${elapsedMs}ms`,
    elapsedMs,
    thresholdMs: threshold,
    coldAddress: targetColdAddress,
    steps,
  };
}

export function buildDeadManSwitchWorkflow({
  rule = {},
  lastActiveAtMs,
  idleThresholdMs,
  coldAddress,
  balances = [],
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  const evaluation = evaluateDeadManSwitch({
    rule,
    lastActiveAtMs,
    idleThresholdMs,
    coldAddress,
    balances,
    nowMs,
  });

  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const ruleId = rule?.id || rule?.ruleId || "dead-man-switch";

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: evaluation.triggered ? "dead_man_switch_triggered" : "dead_man_switch_checked",
      stage: "dead_man_switch",
      allowed: evaluation.triggered,
      reason: evaluation.reason,
      ruleId,
      chainId: Number(rule?.chainId ?? 1),
      metadata: {
        elapsedMs: evaluation.elapsedMs,
        thresholdMs: evaluation.thresholdMs,
        stepCount: evaluation.steps.length,
      },
      nowMs,
    })
  );

  return {
    ...evaluation,
    auditEntries: nextAudit,
  };
}

export function buildAutoRevokeFirewallPlan({
  rule = {},
  allowances = [],
  flaggedSpenders = [],
  compromisedProtocols = [],
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  const flaggedSet = new Set([
    ...(Array.isArray(flaggedSpenders) ? flaggedSpenders.map(normalizeHex) : []),
    ...(Array.isArray(compromisedProtocols) ? compromisedProtocols.map(normalizeHex) : []),
    ...(Array.isArray(rule?.flaggedSpenders) ? rule.flaggedSpenders.map(normalizeHex) : []),
    ...(Array.isArray(rule?.params?.flaggedSpenders) ? rule.params.flaggedSpenders.map(normalizeHex) : []),
  ].filter(Boolean));

  const revokeSteps = [];
  for (const item of Array.isArray(allowances) ? allowances : []) {
    const spender = normalizeHex(item?.spender);
    const tokenAddress = normalizeHex(item?.tokenAddress);
    const protocolId = normalizeHex(item?.protocolId || item?.protocol || "");
    const allowanceWei = BigInt(String(item?.allowanceWei ?? "0"));

    const isFlagged =
      flaggedSet.has(spender) ||
      (protocolId && flaggedSet.has(protocolId)) ||
      Boolean(item?.flagged || item?.compromised);

    if (!isFlagged || allowanceWei <= 0n || !tokenAddress || !spender) {
      continue;
    }

    revokeSteps.push({
      index: revokeSteps.length,
      kind: "AUTO_REVOKE_APPROVAL",
      chainId: Number(item?.chainId ?? rule?.chainId ?? 1),
      to: tokenAddress,
      spender,
      valueWei: "0",
      data: encodeApproveZeroCalldata(spender),
      previousAllowanceWei: allowanceWei.toString(),
    });
  }

  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const ruleId = rule?.id || rule?.ruleId || "auto-revoke-firewall";

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: revokeSteps.length > 0 ? "auto_revoke_triggered" : "auto_revoke_clean",
      stage: "auto_revoke_firewall",
      allowed: revokeSteps.length > 0,
      reason:
        revokeSteps.length > 0
          ? `Prepared ${revokeSteps.length} zero-allowance revoke call(s)`
          : "No active allowances matched flagged spenders or protocols",
      ruleId,
      chainId: Number(rule?.chainId ?? 1),
      metadata: {
        revokeCount: revokeSteps.length,
        flaggedCount: flaggedSet.size,
      },
      nowMs,
    })
  );

  return {
    triggered: revokeSteps.length > 0,
    revokeCount: revokeSteps.length,
    steps: revokeSteps,
    auditEntries: nextAudit,
  };
}
