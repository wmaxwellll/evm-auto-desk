import {
  requestErc7715ViaProvider,
  revokeErc7715ViaProvider,
} from "./reownProviderBridge.js";

export const SESSION_MODES = {
  EIP_7702_DELEGATION: "eip-7702",
  ERC_7579_SESSION: "erc-7579",
  ERC_7715_PERMISSIONS: "erc-7715",
};

export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function isSessionExpired(session, nowMs = Date.now()) {
  if (!session?.expiresAt) return false;
  const expiryMs = Date.parse(session.expiresAt);
  if (Number.isNaN(expiryMs)) return false;
  return nowMs >= expiryMs;
}

export function getSessionTimeRemainingSec(session, nowMs = Date.now()) {
  if (!session?.expiresAt) return null;
  const expiryMs = Date.parse(session.expiresAt);
  if (Number.isNaN(expiryMs)) return null;
  return Math.max(0, Math.floor((expiryMs - nowMs) / 1000));
}

export function buildPermissionRequest({
  account,
  chainId,
  rule,
  mode = SESSION_MODES.ERC_7715_PERMISSIONS,
  sessionKeyAddress = null,
  ttlMs = DEFAULT_SESSION_TTL_MS,
  nowMs = Date.now(),
}) {
  const policy = rule?.sessionPolicy ?? {};
  const allowedTargets = Array.isArray(policy.allowedTargets)
    ? policy.allowedTargets.filter(Boolean)
    : [];

  return {
    mode,
    account,
    chainId: Number(chainId ?? rule?.chainId ?? 84532),
    sessionKeyAddress,
    expiresAt:
      policy.expiresAt ?? new Date(nowMs + Number(ttlMs || DEFAULT_SESSION_TTL_MS)).toISOString(),
    spendLimitWei: String(policy.maxSpendWei ?? "0"),
    maxGasGwei: policy.maxGasGwei ?? null,
    allowedTargets,
    ruleId: rule?.id ?? rule?.ruleId ?? "unknown-rule",
    revoked: false,
    revokedAt: null,
  };
}

export function validateSessionPermission(session, nowMs = Date.now()) {
  if (!session || !session.account) {
    return { valid: false, reason: "No connected wallet account" };
  }

  if (session.revoked || session.status === "revoked") {
    return { valid: false, reason: "Session permission was revoked" };
  }

  if (isSessionExpired(session, nowMs)) {
    return { valid: false, reason: "Session permission expired" };
  }

  return { valid: true, reason: "Session permission active" };
}

export async function requestScopedSession({
  provider,
  account,
  chainId,
  rule,
  mode = SESSION_MODES.ERC_7715_PERMISSIONS,
  sessionKeyAddress = null,
  ttlMs = DEFAULT_SESSION_TTL_MS,
  nowMs = Date.now(),
}) {
  if (!account) {
    throw new Error("Wallet account address is required before requesting session permissions");
  }

  const requestPayload = buildPermissionRequest({
    account,
    chainId,
    rule,
    mode,
    sessionKeyAddress,
    ttlMs,
    nowMs,
  });

  if (!provider || typeof provider.request !== "function") {
    return {
      status: "draft_prepared",
      grantedAt: new Date(nowMs).toISOString(),
      ...requestPayload,
    };
  }

  if (mode === SESSION_MODES.ERC_7715_PERMISSIONS) {
    try {
      const granted = await requestErc7715ViaProvider(provider, {
        account,
        chainId: requestPayload.chainId,
        sessionKeyAddress,
        expiresAtIso: requestPayload.expiresAt,
        maxSpendWei: requestPayload.spendLimitWei,
        allowedTargets: requestPayload.allowedTargets,
        ruleId: requestPayload.ruleId,
      });

      return {
        status: "granted",
        grantedAt: new Date(nowMs).toISOString(),
        revoked: false,
        revokedAt: null,
        permissionId: granted.permissionId,
        permissionsContext: granted.permissionsContext,
        rawResponse: granted.rawResponse ?? null,
        ...requestPayload,
      };
    } catch {
      // Fallback for wallets that don't yet expose ERC-7715 wallet_requestExecutionPermissions
      return {
        status: "wallet_connected_local_policy",
        grantedAt: new Date(nowMs).toISOString(),
        revoked: false,
        revokedAt: null,
        permissionId: null,
        permissionsContext: null,
        ...requestPayload,
      };
    }
  }

  const method =
    mode === SESSION_MODES.EIP_7702_DELEGATION
      ? "wallet_sendCalls"
      : "wallet_requestExecutionPermissions";

  const response = await provider.request({
    method,
    params: [requestPayload],
  });

  return {
    status: "granted",
    grantedAt: new Date(nowMs).toISOString(),
    revoked: false,
    revokedAt: null,
    permissionId: response?.permissionId ?? response?.id ?? null,
    permissionsContext: response?.permissionsContext ?? null,
    rawResponse: response ?? null,
    ...requestPayload,
  };
}

export async function revokeSessionPermission(session, { provider = null, nowMs = Date.now() } = {}) {
  const revokedAt = new Date(nowMs).toISOString();

  if (provider && typeof provider.request === "function") {
    try {
      await revokeErc7715ViaProvider(provider, {
        permissionId: session?.permissionId,
        permissionsContext: session?.permissionsContext,
        account: session?.account,
      });
    } catch {
      // Local revocation still takes effect even if the wallet does not support remote revoke RPC.
    }
  }

  return {
    ...(session || {}),
    status: "revoked",
    revoked: true,
    revokedAt,
  };
}

export async function renewSessionPermission(
  session,
  {
    provider = null,
    rule = null,
    ttlMs = DEFAULT_SESSION_TTL_MS,
    nowMs = Date.now(),
  } = {}
) {
  const account = session?.account ?? null;
  const chainId = Number(session?.chainId ?? rule?.chainId ?? 84532);
  const mode = session?.mode ?? SESSION_MODES.ERC_7715_PERMISSIONS;
  const sessionKeyAddress = session?.sessionKeyAddress ?? null;

  const refreshedRule = {
    ...(rule || {}),
    id: session?.ruleId ?? rule?.id ?? rule?.ruleId ?? "unknown-rule",
    chainId,
    sessionPolicy: {
      ...(rule?.sessionPolicy || {}),
      maxSpendWei: session?.spendLimitWei ?? rule?.sessionPolicy?.maxSpendWei ?? "0",
      maxGasGwei: session?.maxGasGwei ?? rule?.sessionPolicy?.maxGasGwei ?? null,
      allowedTargets: Array.isArray(session?.allowedTargets)
        ? session.allowedTargets
        : rule?.sessionPolicy?.allowedTargets ?? [],
      expiresAt: new Date(nowMs + Number(ttlMs || DEFAULT_SESSION_TTL_MS)).toISOString(),
    },
  };

  if (!account) {
    return {
      ...buildPermissionRequest({
        account: null,
        chainId,
        rule: refreshedRule,
        mode,
        sessionKeyAddress,
        ttlMs,
        nowMs,
      }),
      status: "awaiting_wallet",
      lastError: "Connect a wallet account before renewing session permissions",
    };
  }

  const renewed = await requestScopedSession({
    provider,
    account,
    chainId,
    rule: refreshedRule,
    mode,
    sessionKeyAddress,
    ttlMs,
    nowMs,
  });

  return {
    ...renewed,
    renewedAt: new Date(nowMs).toISOString(),
    previousPermissionId: session?.permissionId ?? null,
  };
}

export async function requestLiveExecutionPermissions(provider, payload = {}) {
  if (!provider || typeof provider.request !== "function") {
    return {
      granted: false,
      fallback: "local_policy",
      error: "provider_unavailable",
      permission: null,
    };
  }
  try {
    const result = await provider.request({
      method: "wallet_requestExecutionPermissions",
      params: [payload],
    });
    return {
      granted: true,
      fallback: null,
      error: null,
      permission: result,
    };
  } catch (err) {
    return {
      granted: false,
      fallback: "local_policy",
      error: err?.message || "wallet_requestExecutionPermissions_unsupported",
      permission: null,
    };
  }
}

export async function revokeLiveExecutionPermission(provider, permissionContext) {
  if (!provider || typeof provider.request !== "function") {
    return { revoked: false, error: "provider_unavailable" };
  }
  try {
    await provider.request({
      method: "wallet_revokeExecutionPermission",
      params: [{ permissionContext }],
    });
    return { revoked: true, error: null };
  } catch (err) {
    return {
      revoked: false,
      error: err?.message || "wallet_revokeExecutionPermission_unsupported",
    };
  }
}

export async function sendBatchCalls(provider, { from, chainId, calls = [], atomicRequired = true } = {}) {
  if (!provider || typeof provider.request !== "function") {
    return { ok: false, bundleId: null, error: "provider_unavailable" };
  }
  const chainHex =
    typeof chainId === "string" && chainId.startsWith("0x")
      ? chainId.toLowerCase()
      : `0x${Number(chainId || 84532).toString(16)}`;

  try {
    const bundleId = await provider.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          from,
          chainId: chainHex,
          atomicRequired,
          calls,
        },
      ],
    });
    return { ok: true, bundleId, error: null };
  } catch (err) {
    return {
      ok: false,
      bundleId: null,
      error: err?.message || "wallet_sendCalls_failed",
    };
  }
}
