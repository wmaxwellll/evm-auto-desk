export function toHexChainId(chainId) {
  const num = Number(chainId);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid chainId: ${chainId}`);
  }
  return `0x${num.toString(16)}`;
}

export function toHexValue(weiStr = "0") {
  const raw = weiStr === null || weiStr === undefined || weiStr === "" ? "0" : String(weiStr);
  const big = BigInt(raw);
  if (big < 0n) {
    throw new Error("Transaction value cannot be negative");
  }
  return `0x${big.toString(16)}`;
}

export function extractConnectedAccount(provider) {
  const addr =
    provider?.selectedAddress ??
    provider?.accounts?.[0] ??
    provider?.session?.namespaces?.eip155?.accounts?.[0]?.split(":")[2] ??
    null;
  return typeof addr === "string" && addr.length > 0 ? addr : null;
}

export function buildErc7715PermissionPayload({
  account,
  chainId,
  sessionKeyAddress,
  expiresAtIso,
  maxSpendWei = "0",
  allowedTargets = [],
  ruleId = "unknown-rule",
}) {
  const expirySec = expiresAtIso
    ? Math.floor(Date.parse(expiresAtIso) / 1000)
    : Math.floor((Date.now() + 24 * 60 * 60 * 1000) / 1000);

  return [
    {
      chainId: toHexChainId(chainId),
      from: account,
      to: sessionKeyAddress || account,
      permission: {
        type: "native-token-transfer",
        data: {
          allowance: toHexValue(maxSpendWei),
          allowedTargets,
          ruleId,
        },
      },
      rules: [
        {
          type: "expiry",
          data: {
            timestamp: expirySec,
          },
        },
      ],
    },
  ];
}

export async function requestErc7715ViaProvider(provider, permissionArgs) {
  if (!provider || typeof provider.request !== "function") {
    throw new Error("EIP-1193 provider with .request() is required");
  }

  const params = buildErc7715PermissionPayload(permissionArgs);
  const rawResponse = await provider.request({
    method: "wallet_requestExecutionPermissions",
    params,
  });

  const first = Array.isArray(rawResponse) ? rawResponse[0] : rawResponse;
  return {
    permissionId: first?.id ?? first?.permissionId ?? null,
    permissionsContext: first?.permissionsContext ?? first?.context ?? null,
    rawResponse,
  };
}

export async function revokeErc7715ViaProvider(provider, { permissionId, permissionsContext, account }) {
  if (!provider || typeof provider.request !== "function") {
    return { revokedRemote: false };
  }

  const targetRef = permissionsContext || permissionId;
  if (!targetRef) {
    return { revokedRemote: false };
  }

  await provider.request({
    method: "wallet_revokeExecutionPermission",
    params: [{ permissionId: targetRef, permissionsContext, account }],
  });

  return { revokedRemote: true };
}

export async function sendCallsViaProvider(
  provider,
  {
    account,
    chainId,
    calls = [],
    permissionsContext = null,
    atomicRequired = true,
  }
) {
  if (!provider || typeof provider.request !== "function") {
    throw new Error("EIP-1193 provider with .request() is required for wallet_sendCalls");
  }
  if (!account) {
    throw new Error("Connected account is required for wallet_sendCalls");
  }
  if (!Array.isArray(calls) || calls.length === 0) {
    throw new Error("At least one call is required for wallet_sendCalls");
  }

  const formattedCalls = calls.map((call, idx) => {
    if (!call?.to) {
      throw new Error(`Call #${idx + 1} is missing target address (to)`);
    }
    return {
      to: call.to,
      value: toHexValue(call.valueWei ?? call.value ?? "0"),
      data: call.data && String(call.data).startsWith("0x") ? call.data : "0x",
    };
  });

  const batchRequest = {
    version: "1.0",
    from: account,
    chainId: toHexChainId(chainId),
    atomicRequired: Boolean(atomicRequired),
    calls: formattedCalls,
  };

  if (permissionsContext) {
    batchRequest.capabilities = {
      permissions: {
        context: permissionsContext,
      },
    };
  }

  const response = await provider.request({
    method: "wallet_sendCalls",
    params: [batchRequest],
  });

  const bundleId =
    typeof response === "string"
      ? response
      : response?.id ?? response?.bundleId ?? response?.txHash ?? null;

  let callsStatus = null;
  if (bundleId) {
    try {
      callsStatus = await provider.request({
        method: "wallet_getCallsStatus",
        params: [bundleId],
      });
    } catch {
      // Optional EIP-5792 status check; ignore if wallet does not implement getCallsStatus.
    }
  }

  return {
    bundleId,
    callsStatus,
    rawResponse: response,
  };
}

function toChainHex(chainId) {
  if (typeof chainId === "string" && chainId.startsWith("0x")) {
    return chainId.toLowerCase();
  }
  const parsed = Number(chainId || 84532);
  return `0x${Number.isFinite(parsed) ? parsed.toString(16) : "14a34"}`;
}

function normalizeCapabilitiesMap(rawCaps, chainId) {
  if (!rawCaps || typeof rawCaps !== "object") return {};
  const hexKey = toChainHex(chainId);
  const decKey = String(Number.parseInt(hexKey, 16));
  const chainCaps =
    rawCaps[hexKey] ??
    rawCaps[chainId] ??
    rawCaps[decKey] ??
    rawCaps;
  return chainCaps && typeof chainCaps === "object" ? chainCaps : {};
}

export async function detectWalletCapabilities(provider, { account, chainId = 84532 } = {}) {
  const chainHex = toChainHex(chainId);
  if (!provider || typeof provider.request !== "function") {
    return {
      supported: false,
      chainId: Number.parseInt(chainHex, 16),
      chainHex,
      supportsSendCalls: false,
      supportsAtomicBatch: false,
      supportsPermissions7715: false,
      raw: null,
      error: "provider_unavailable",
    };
  }

  try {
    const params = account ? [account, [chainHex]] : account === undefined ? undefined : [account];
    const raw =
      params !== undefined
        ? await provider.request({ method: "wallet_getCapabilities", params })
        : await provider.request({ method: "wallet_getCapabilities" });

    const caps = normalizeCapabilitiesMap(raw, chainId);
    const atomicStatus = caps?.atomicBatch?.status ?? caps?.atomic?.status;
    const supportsAtomicBatch =
      Boolean(caps?.atomicBatch?.supported) ||
      atomicStatus === "supported" ||
      atomicStatus === "ready";
    const supportsSendCalls =
      Boolean(caps?.sendCalls?.supported) ||
      Boolean(caps?.paymasterService?.supported) ||
      supportsAtomicBatch;
    const supportsPermissions7715 =
      Boolean(caps?.permissions?.supported) ||
      Boolean(caps?.erc7715?.supported) ||
      Boolean(caps?.sessionKeys?.supported);

    return {
      supported: true,
      chainId: Number.parseInt(chainHex, 16),
      chainHex,
      supportsSendCalls,
      supportsAtomicBatch,
      supportsPermissions7715,
      raw,
      error: null,
    };
  } catch (err) {
    return {
      supported: false,
      chainId: Number.parseInt(chainHex, 16),
      chainHex,
      supportsSendCalls: false,
      supportsAtomicBatch: false,
      supportsPermissions7715: false,
      raw: null,
      error: err?.message || "wallet_getCapabilities_unsupported",
    };
  }
}

export function resolveExecutionTier(capabilities = {}, { hasGrantedPermission = false } = {}) {
  if (capabilities?.supportsPermissions7715 && hasGrantedPermission) {
    return {
      tier: "headless_7715",
      requiresManualConfirmation: false,
      sessionStatus: "granted",
      reason: "wallet_erc7715_active",
    };
  }
  if (capabilities?.supportsSendCalls || capabilities?.supportsAtomicBatch) {
    return {
      tier: "batched_5792",
      requiresManualConfirmation: true,
      sessionStatus: "wallet_connected_local_policy",
      reason: "wallet_5792_batch_no_7715",
    };
  }
  return {
    tier: "manual_local_policy",
    requiresManualConfirmation: true,
    sessionStatus: "wallet_connected_local_policy",
    reason: capabilities?.error || "wallet_lacks_7715_capabilities",
  };
}
