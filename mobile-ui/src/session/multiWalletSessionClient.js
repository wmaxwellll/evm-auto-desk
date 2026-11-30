import { validateSessionPermission } from "./sessionKeyClient.js";
import { createAuditEntry, appendAuditEntry } from "./executionAuditJournal.js";

function normalizeHexAddress(addr) {
  return typeof addr === "string" ? addr.trim().toLowerCase() : "";
}

export function normalizePermissionGrant({
  walletId = "wallet-1",
  providerName = "WalletConnect",
  account,
  chainId,
  delegationMode = "ERC-7715",
  eip7702Authority = null,
  sessionKeyAddress = null,
  allowedTargets = [],
  spendLimitWei = "0",
  issuedAtMs = Date.now(),
  expiresAtMs = Date.now() + 3600_000,
  permissionId = null,
} = {}) {
  const normalizedAccount = normalizeHexAddress(account);
  if (!normalizedAccount) {
    throw new Error("Valid account address is required for session permission");
  }
  const numericChainId = Number(chainId);
  if (!Number.isInteger(numericChainId) || numericChainId <= 0) {
    throw new Error("Valid positive chainId is required for session permission");
  }
  const expiresNum = Number(expiresAtMs);
  if (!Number.isFinite(expiresNum) || expiresNum <= Number(issuedAtMs)) {
    throw new Error("expiresAtMs must be greater than issuedAtMs");
  }

  return {
    id: permissionId || `perm_${walletId}_${numericChainId}_${issuedAtMs}`,
    walletId,
    providerName,
    account: normalizedAccount,
    chainId: numericChainId,
    mode: delegationMode,
    delegationMode,
    eip7702Authority: eip7702Authority ? normalizeHexAddress(eip7702Authority) : null,
    sessionKeyAddress: sessionKeyAddress ? normalizeHexAddress(sessionKeyAddress) : null,
    allowedTargets: Array.isArray(allowedTargets)
      ? allowedTargets.map(normalizeHexAddress).filter(Boolean)
      : [],
    spendLimitWei: String(spendLimitWei ?? "0"),
    issuedAtMs: Number(issuedAtMs),
    expiresAtMs: expiresNum,
    revoked: false,
    revokedAtMs: null,
  };
}

export async function probeWalletCapabilities(rpcRequestFn, { account, chainIds = [1, 8453, 42161, 10, 137] } = {}) {
  if (typeof rpcRequestFn !== "function") {
    return { supported: false, reason: "rpc_request_fn_missing", capabilities: {} };
  }
  try {
    const raw = await rpcRequestFn({
      method: "wallet_getCapabilities",
      params: account ? [normalizeHexAddress(account), chainIds] : [chainIds],
    });
    return {
      supported: true,
      reason: null,
      capabilities: raw && typeof raw === "object" ? raw : {},
    };
  } catch (err) {
    return {
      supported: false,
      reason: err?.shortMessage || err?.reason || err?.message || "wallet_getCapabilities_unsupported",
      capabilities: {},
    };
  }
}

export async function requestScopedSessionPermission({
  rpcRequestFn,
  walletId = "wallet-1",
  providerName = "WalletConnect",
  account,
  chainId,
  delegationMode = "ERC-7715",
  eip7702Authority = null,
  sessionKeyAddress = null,
  allowedTargets = [],
  spendLimitWei = "0",
  ttlMs = 3600_000,
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  const expiresAtMs = Number(nowMs) + Number(ttlMs);

  let walletGrantMeta = null;
  if (typeof rpcRequestFn === "function") {
    const rpcResult = await rpcRequestFn({
      method: "wallet_grantPermissions",
      params: [
        {
          account: normalizeHexAddress(account),
          chainId: Number(chainId),
          expiry: Math.floor(expiresAtMs / 1000),
          delegationMode,
          eip7702Authority: eip7702Authority ? normalizeHexAddress(eip7702Authority) : undefined,
          sessionKeyAddress: sessionKeyAddress ? normalizeHexAddress(sessionKeyAddress) : undefined,
          allowedTargets: allowedTargets.map(normalizeHexAddress).filter(Boolean),
          spendLimitWei: String(spendLimitWei ?? "0"),
        },
      ],
    });
    walletGrantMeta = rpcResult && typeof rpcResult === "object" ? rpcResult : null;
  }

  const session = normalizePermissionGrant({
    walletId,
    providerName,
    account,
    chainId,
    delegationMode,
    eip7702Authority: walletGrantMeta?.eip7702Authority ?? eip7702Authority,
    sessionKeyAddress: walletGrantMeta?.sessionKeyAddress ?? sessionKeyAddress,
    allowedTargets: walletGrantMeta?.allowedTargets ?? allowedTargets,
    spendLimitWei: walletGrantMeta?.spendLimitWei ?? spendLimitWei,
    issuedAtMs: nowMs,
    expiresAtMs: walletGrantMeta?.expiresAtMs ?? expiresAtMs,
    permissionId: walletGrantMeta?.permissionId ?? walletGrantMeta?.id ?? null,
  });

  nextAudit = appendAuditEntry(
    nextAudit,
    createAuditEntry({
      eventType: "session_permission_granted",
      stage: "session_permission",
      allowed: true,
      reason: `Granted ${delegationMode} session for ${session.account} on chain ${session.chainId}`,
      ruleId: session.id,
      chainId: session.chainId,
      metadata: {
        walletId: session.walletId,
        providerName: session.providerName,
        expiresAtMs: session.expiresAtMs,
        spendLimitWei: session.spendLimitWei,
      },
      nowMs,
    })
  );

  return { session, auditEntries: nextAudit };
}

export function upsertSessionInRegistry(registry = [], session) {
  const list = Array.isArray(registry) ? [...registry] : [];
  const idx = list.findIndex((item) => item.id === session.id);
  if (idx >= 0) {
    list[idx] = { ...session };
    return list;
  }
  list.push({ ...session });
  return list;
}

export function revokeSessionInRegistry(registry = [], sessionId, { nowMs = Date.now(), auditEntries = [] } = {}) {
  const list = Array.isArray(registry) ? [...registry] : [];
  let nextAudit = Array.isArray(auditEntries) ? [...auditEntries] : [];
  let revokedSession = null;

  const nextList = list.map((item) => {
    if (item.id !== sessionId) return { ...item };
    revokedSession = {
      ...item,
      revoked: true,
      revokedAtMs: Number(nowMs),
    };
    return revokedSession;
  });

  if (revokedSession) {
    nextAudit = appendAuditEntry(
      nextAudit,
      createAuditEntry({
        eventType: "session_permission_revoked",
        stage: "session_permission",
        allowed: false,
        reason: `Revoked session ${revokedSession.id}`,
        ruleId: revokedSession.id,
        chainId: revokedSession.chainId,
        metadata: { walletId: revokedSession.walletId, account: revokedSession.account },
        nowMs,
      })
    );
  }

  return { registry: nextList, revokedSession, auditEntries: nextAudit };
}

export function selectActiveSessionForExecution(
  registry = [],
  { account = null, walletId = null, chainId = null, targetContract = null, amountWei = "0", nowMs = Date.now() } = {}
) {
  const list = Array.isArray(registry) ? registry : [];
  const normAccount = account ? normalizeHexAddress(account) : null;
  const normTarget = targetContract ? normalizeHexAddress(targetContract) : null;
  const requestedSpend = BigInt(String(amountWei ?? "0"));

  for (const candidate of list) {
    if (normAccount && normalizeHexAddress(candidate.account) !== normAccount) continue;
    if (walletId && candidate.walletId !== walletId) continue;
    if (chainId != null && Number(candidate.chainId) !== Number(chainId)) continue;

    const status = validateSessionPermission(candidate, nowMs);
    if (!status.valid) continue;

    if (normTarget && Array.isArray(candidate.allowedTargets) && candidate.allowedTargets.length > 0) {
      const targets = candidate.allowedTargets.map(normalizeHexAddress);
      if (!targets.includes(normTarget)) continue;
    }

    const cap = BigInt(String(candidate.spendLimitWei ?? "0"));
    if (cap > 0n && requestedSpend > cap) continue;

    return { matched: true, session: candidate, reason: "active_session_matched" };
  }

  return { matched: false, session: null, reason: "no_matching_active_session" };
}

export async function renewSessionPermission({
  registry = [],
  sessionId,
  rpcRequestFn = null,
  ttlMs = 3600_000,
  spendLimitWei = null,
  allowedTargets = null,
  sessionKeyAddress = null,
  nowMs = Date.now(),
  auditEntries = [],
} = {}) {
  const list = Array.isArray(registry) ? [...registry] : [];
  const existing = list.find((s) => s.id === sessionId);
  if (!existing) {
    throw new Error(`Session not found for renewal: ${sessionId}`);
  }

  const revokedResult = revokeSessionInRegistry(list, sessionId, {
    nowMs,
    auditEntries,
  });

  const { session: renewedSession, auditEntries: grantedAudit } = await requestScopedSessionPermission({
    rpcRequestFn,
    walletId: existing.walletId,
    providerName: existing.providerName,
    account: existing.account,
    chainId: existing.chainId,
    delegationMode: existing.delegationMode || existing.mode || "ERC-7715",
    eip7702Authority: existing.eip7702Authority ?? null,
    sessionKeyAddress: sessionKeyAddress ?? existing.sessionKeyAddress ?? null,
    allowedTargets: Array.isArray(allowedTargets) ? allowedTargets : existing.allowedTargets,
    spendLimitWei: spendLimitWei ?? existing.spendLimitWei,
    ttlMs,
    nowMs,
    auditEntries: revokedResult.auditEntries,
  });

  const updatedSession = {
    ...renewedSession,
    renewedFromId: existing.id,
  };

  const nextRegistry = upsertSessionInRegistry(revokedResult.registry, updatedSession);
  const nextAudit = appendAuditEntry(
    grantedAudit,
    createAuditEntry({
      eventType: "session_permission_renewed",
      stage: "session_permission",
      allowed: true,
      reason: `Renewed session ${existing.id} into ${updatedSession.id}`,
      ruleId: updatedSession.id,
      chainId: updatedSession.chainId,
      metadata: {
        previousSessionId: existing.id,
        newSessionId: updatedSession.id,
        expiresAtMs: updatedSession.expiresAtMs,
      },
      nowMs,
    })
  );

  return {
    registry: nextRegistry,
    previousSession: revokedResult.revokedSession,
    session: updatedSession,
    auditEntries: nextAudit,
  };
}
