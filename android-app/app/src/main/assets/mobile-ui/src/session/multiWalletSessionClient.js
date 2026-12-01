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

function normalizeHexLower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isHexAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

function isHexSelector(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{8}$/.test(value.trim());
}

export function validateEip7702AndErc7579Scope(sessionOrScope = {}, action = {}, nowMs = Date.now()) {
  const scope = sessionOrScope?.session || sessionOrScope?.permission || sessionOrScope || {};
  const eip7702 = scope.eip7702 || sessionOrScope?.eip7702 || null;
  const erc7579 = scope.erc7579 || sessionOrScope?.erc7579 || null;

  if (eip7702) {
    if (eip7702.enabled === false) {
      return { allowed: false, stage: "eip7702", reason: "EIP-7702 delegation is disabled for session" };
    }
    const delegateAddress = eip7702.delegateAddress ?? eip7702.delegationTarget ?? null;
    if (delegateAddress !== undefined && delegateAddress !== null && delegateAddress !== "") {
      if (!isHexAddress(delegateAddress)) {
        return { allowed: false, stage: "eip7702", reason: "Invalid EIP-7702 delegate contract address" };
      }
    }
    if (
      eip7702.chainId !== undefined &&
      eip7702.chainId !== null &&
      action?.chainId !== undefined &&
      action?.chainId !== null &&
      Number(eip7702.chainId) !== Number(action.chainId)
    ) {
      return { allowed: false, stage: "eip7702", reason: "EIP-7702 delegation chainId mismatch" };
    }
  }

  if (erc7579) {
    if (erc7579.enabled === false) {
      return { allowed: false, stage: "erc7579", reason: "ERC-7579 session module is disabled" };
    }
    if (
      erc7579.validUntilMs !== undefined &&
      erc7579.validUntilMs !== null &&
      Number(nowMs) > Number(erc7579.validUntilMs)
    ) {
      return { allowed: false, stage: "erc7579", reason: "ERC-7579 session permission window expired" };
    }
    if (
      erc7579.validAfterMs !== undefined &&
      erc7579.validAfterMs !== null &&
      Number(nowMs) < Number(erc7579.validAfterMs)
    ) {
      return { allowed: false, stage: "erc7579", reason: "ERC-7579 session permission not yet active" };
    }

    const allowedTargets = Array.isArray(erc7579.allowedTargets)
      ? erc7579.allowedTargets.map(normalizeHexLower).filter(Boolean)
      : null;
    const actionTarget = normalizeHexLower(action?.to ?? action?.target ?? action?.contractAddress ?? "");
    if (allowedTargets && allowedTargets.length > 0) {
      if (!actionTarget || !allowedTargets.includes(actionTarget)) {
        return { allowed: false, stage: "erc7579", reason: "Target contract not in ERC-7579 allowedTargets scope" };
      }
    }

    const allowedSelectors = Array.isArray(erc7579.allowedSelectors)
      ? erc7579.allowedSelectors.map(normalizeHexLower).filter(Boolean)
      : null;
    const rawSelector =
      action?.selector ??
      (typeof action?.data === "string" && action.data.length >= 10 ? action.data.slice(0, 10) : "");
    const actionSelector = normalizeHexLower(rawSelector);
    if (allowedSelectors && allowedSelectors.length > 0) {
      if (!actionSelector || !isHexSelector(actionSelector) || !allowedSelectors.includes(actionSelector)) {
        return { allowed: false, stage: "erc7579", reason: "Function selector not in ERC-7579 allowedSelectors scope" };
      }
    }

    const maxValueWeiRaw = erc7579.maxValueWei ?? erc7579.spendLimitWei ?? null;
    if (maxValueWeiRaw !== null && maxValueWeiRaw !== undefined) {
      const maxWei = BigInt(String(maxValueWeiRaw));
      const requestedWei = BigInt(String(action?.valueWei ?? "0"));
      if (requestedWei > maxWei) {
        return {
          allowed: false,
          stage: "erc7579",
          reason: `Requested amount (${requestedWei.toString()} wei) exceeds ERC-7579 scope limit (${maxWei.toString()} wei)`,
        };
      }
    }
  }

  return { allowed: true, stage: "scope", reason: null };
}

export function authorizeScopedSessionAction({ session, action = {}, nowMs = Date.now() } = {}) {
  if (!session) {
    return { allowed: false, stage: "session", reason: "Missing active session" };
  }
  if (session.revoked) {
    return { allowed: false, stage: "session", reason: "Session permission was revoked" };
  }
  if (session.expiresAtMs !== undefined && session.expiresAtMs !== null && Number(nowMs) > Number(session.expiresAtMs)) {
    return { allowed: false, stage: "session", reason: "Session permission expired" };
  }
  if (session.spendLimitWei !== undefined && session.spendLimitWei !== null) {
    const limit = BigInt(String(session.spendLimitWei));
    const req = BigInt(String(action?.valueWei ?? "0"));
    if (req > limit) {
      return {
        allowed: false,
        stage: "session",
        reason: `Requested amount (${req.toString()} wei) exceeds session spendLimitWei (${limit.toString()} wei)`,
      };
    }
  }
  return validateEip7702AndErc7579Scope(session, action, nowMs);
}

export function createReownWalletConnectAdapter({ transport = null, nowFn = () => Date.now() } = {}) {
  const activeSessions = new Map();

  async function connectWalletSession({
    walletLabel = "external-wallet",
    chains = [1, 8453, 42161],
    sessionMetadata = {},
    ttlMs = 24 * 60 * 60 * 1000,
  } = {}) {
    if (!transport || typeof transport.connect !== "function") {
      throw new Error("Reown WalletConnect transport must implement connect()");
    }

    const raw = await transport.connect({
      chains,
      metadata: sessionMetadata,
    });

    const accounts = Array.isArray(raw?.accounts)
      ? raw.accounts.map((a) => String(a).trim()).filter(Boolean)
      : [];
    if (accounts.length === 0) {
      throw new Error("Reown WalletConnect session returned no connected accounts");
    }

    const sessionId = String(raw?.topic || raw?.sessionId || `wc-${nowFn()}-${accounts[0].slice(2, 8)}`);
    const createdAtMs = Number(nowFn());
    const expiresAtMs = Number(raw?.expiresAtMs ?? createdAtMs + Number(ttlMs));

    const record = {
      sessionId,
      walletLabel,
      provider: "reown-walletconnect",
      accounts,
      chainIds: Array.isArray(raw?.chainIds) && raw.chainIds.length > 0 ? raw.chainIds : chains,
      createdAtMs,
      expiresAtMs,
      revoked: false,
      eip7702: sessionMetadata.eip7702 ?? raw?.eip7702 ?? null,
      erc7579: sessionMetadata.erc7579 ?? raw?.erc7579 ?? null,
      spendLimitWei: sessionMetadata.spendLimitWei ?? raw?.spendLimitWei ?? null,
    };

    activeSessions.set(sessionId, record);
    return record;
  }

  async function disconnectWalletSession(sessionId) {
    const key = String(sessionId || "");
    const existing = activeSessions.get(key) || null;
    if (existing) {
      existing.revoked = true;
      activeSessions.delete(key);
    }
    if (transport && typeof transport.disconnect === "function") {
      await transport.disconnect({ sessionId: key, topic: key });
    }
    return { disconnected: true, sessionId: key };
  }

  async function sendScopedTransaction({ sessionId, tx = {}, nowMs = nowFn() } = {}) {
    const key = String(sessionId || "");
    const session = activeSessions.get(key);
    if (!session) {
      throw new Error(`Unknown or disconnected WalletConnect session: ${key}`);
    }

    const auth = authorizeScopedSessionAction({
      session,
      action: tx,
      nowMs,
    });
    if (!auth.allowed) {
      throw new Error(`Scoped session rejected transaction [${auth.stage}]: ${auth.reason}`);
    }

    if (!transport || typeof transport.sendTransaction !== "function") {
      throw new Error("Reown WalletConnect transport must implement sendTransaction()");
    }

    return transport.sendTransaction({
      sessionId: key,
      topic: key,
      tx,
    });
  }

  function listActiveSessions() {
    return [...activeSessions.values()];
  }

  return {
    connectWalletSession,
    disconnectWalletSession,
    sendScopedTransaction,
    listActiveSessions,
  };
}

export async function executeMultiWalletBatch({
  sessionAdapter = null,
  steps = [],
  nowMs = Date.now(),
  stopOnError = false,
} = {}) {
  if (!sessionAdapter || typeof sessionAdapter.sendScopedTransaction !== "function") {
    throw new Error("executeMultiWalletBatch requires a sessionAdapter with sendScopedTransaction()");
  }
  if (!Array.isArray(steps)) {
    throw new Error("steps must be an array");
  }

  const results = [];
  let succeededCount = 0;
  let failedCount = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] || {};
    const stepId = step.stepId || ("step-" + String(i + 1));
    const sessionId = step.sessionId;
    const tx = step.tx || {};
    const stepNowMs = step.nowMs ?? nowMs;

    try {
      const receipt = await sessionAdapter.sendScopedTransaction({
        sessionId,
        tx,
        nowMs: stepNowMs,
      });
      succeededCount += 1;
      results.push({
        index: i,
        stepId,
        sessionId,
        status: "fulfilled",
        receipt,
      });
    } catch (err) {
      failedCount += 1;
      const errorMessage = err instanceof Error ? err.message : String(err);
      results.push({
        index: i,
        stepId,
        sessionId,
        status: "rejected",
        error: errorMessage,
      });
      if (stopOnError) {
        break;
      }
    }
  }

  return {
    totalSteps: steps.length,
    succeededCount,
    failedCount,
    allSucceeded: failedCount === 0 && results.length === steps.length,
    results,
  };
}
