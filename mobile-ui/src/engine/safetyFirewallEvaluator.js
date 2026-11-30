import { encodeErc20ApproveCalldata } from "./swapCalldataEncoder.js";

const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function normAddr(addr) {
  return typeof addr === "string" && HEX_ADDR_RE.test(addr.trim())
    ? addr.trim().toLowerCase()
    : null;
}

export function evaluateAutoRevokeAllowances({
  allowances = [],
  flaggedSpenders = [],
  chainId = null,
} = {}) {
  const flaggedSet = new Set(
    (Array.isArray(flaggedSpenders) ? flaggedSpenders : [])
      .map(normAddr)
      .filter(Boolean)
  );

  const revocations = [];
  const skipped = [];

  for (const item of Array.isArray(allowances) ? allowances : []) {
    const tokenAddress = normAddr(item?.tokenAddress ?? item?.token);
    const spender = normAddr(item?.spender);
    const currentAllowanceRaw = item?.allowanceWei ?? item?.amountWei ?? "0";
    const allowanceWei = BigInt(String(currentAllowanceRaw));
    const itemChainId = item?.chainId ?? chainId ?? null;

    if (!tokenAddress || !spender) {
      skipped.push({ item, reason: "invalid_token_or_spender" });
      continue;
    }

    if (chainId !== null && chainId !== undefined && itemChainId !== null && Number(itemChainId) !== Number(chainId)) {
      skipped.push({ item, reason: "chain_mismatch" });
      continue;
    }

    if (allowanceWei <= 0n) {
      skipped.push({ item, reason: "already_zero_allowance" });
      continue;
    }

    const isFlagged = Boolean(item?.flagged) || flaggedSet.has(spender);
    if (!isFlagged) {
      skipped.push({ item, reason: "spender_not_flagged" });
      continue;
    }

    const calldata = encodeErc20ApproveCalldata({
      spender,
      amountWei: "0",
    });

    revocations.push({
      kind: "REVOKE_ALLOWANCE",
      chainId: itemChainId,
      to: tokenAddress,
      spender,
      previousAllowanceWei: allowanceWei.toString(),
      valueWei: "0",
      data: calldata,
      reason: item?.reason || "flagged_spender_auto_revoke",
    });
  }

  return {
    shouldRevoke: revocations.length > 0,
    revocations,
    skipped,
  };
}

export function evaluateInactivitySweepRule({
  account = null,
  chainId = null,
  lastActivityAtMs = null,
  inactivityThresholdMs = 90 * 24 * 60 * 60 * 1000,
  nowMs = Date.now(),
  sweepDestination = null,
  balances = [],
} = {}) {
  const dest = normAddr(sweepDestination);
  const now = Number(nowMs);
  const threshold = Number(inactivityThresholdMs);

  if (!Number.isFinite(now) || !Number.isFinite(threshold) || threshold <= 0) {
    return { triggered: false, reason: "invalid_timing_parameters", elapsedMs: 0, sweepActions: [] };
  }

  if (lastActivityAtMs === null || lastActivityAtMs === undefined) {
    return { triggered: false, reason: "missing_last_activity_timestamp", elapsedMs: 0, sweepActions: [] };
  }

  const elapsedMs = Math.max(0, now - Number(lastActivityAtMs));
  if (elapsedMs < threshold) {
    return {
      triggered: false,
      reason: "inactivity_threshold_not_reached",
      elapsedMs,
      remainingMs: threshold - elapsedMs,
      sweepActions: [],
    };
  }

  if (!dest) {
    return {
      triggered: false,
      reason: "missing_or_invalid_sweep_destination",
      elapsedMs,
      sweepActions: [],
    };
  }

  const sweepActions = [];
  for (const bal of Array.isArray(balances) ? balances : []) {
    const amountWei = BigInt(String(bal?.amountWei ?? bal?.balanceWei ?? "0"));
    if (amountWei <= 0n) continue;

    const tokenAddress = bal?.tokenAddress ? normAddr(bal.tokenAddress) : null;
    if (bal?.tokenAddress && !tokenAddress) continue;

    sweepActions.push({
      kind: tokenAddress ? "ERC20_SWEEP" : "NATIVE_SWEEP",
      account: normAddr(account),
      chainId: bal?.chainId ?? chainId ?? null,
      tokenAddress,
      to: tokenAddress || dest,
      recipient: dest,
      valueWei: tokenAddress ? "0" : amountWei.toString(),
      amountWei: amountWei.toString(),
    });
  }

  return {
    triggered: true,
    reason: "inactivity_threshold_exceeded",
    elapsedMs,
    sweepDestination: dest,
    sweepActions,
  };
}
