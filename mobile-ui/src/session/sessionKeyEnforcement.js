export const ACCOUNT_EXECUTION_MODE = Object.freeze({
  EIP_7702: "EIP_7702",
  ERC_4337: "ERC_4337",
  INTERACTIVE_WALLET: "INTERACTIVE_WALLET",
});

export const GAS_STRATEGY = Object.freeze({
  PAYMASTER_SPONSORED: "PAYMASTER_SPONSORED",
  NATIVE_GAS: "NATIVE_GAS",
  FALLBACK_APPROVAL: "FALLBACK_APPROVAL",
});

function normalizeHex(val) {
  return typeof val === "string" ? val.trim().toLowerCase() : "";
}

function normalizeSelector(sel) {
  const s = normalizeHex(sel);
  if (!s) return "";
  const withPrefix = s.startsWith("0x") ? s : `0x${s}`;
  return withPrefix.slice(0, 10);
}

function toBigIntSafe(val, fallback = 0n) {
  if (typeof val === "bigint") return val >= 0n ? val : fallback;
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) return BigInt(Math.trunc(val));
  if (typeof val === "string" && /^\d+$/.test(val.trim())) return BigInt(val.trim());
  return fallback;
}

export function resolveChainAccountMode({
  chainId,
  chainCapabilities = {},
  preferredMode = null,
} = {}) {
  const cid = Number(chainId);
  const caps = chainCapabilities?.[cid] || chainCapabilities?.[String(cid)] || {};
  const supports7702 = Boolean(caps.eip7702 ?? caps.supportsEip7702 ?? false);
  const supports4337 = Boolean(caps.erc4337 ?? caps.supportsErc4337 ?? true);

  if (preferredMode === ACCOUNT_EXECUTION_MODE.EIP_7702 && supports7702) {
    return {
      ok: true,
      mode: ACCOUNT_EXECUTION_MODE.EIP_7702,
      chainId: cid,
      reason: "EIP_7702_SUPPORTED",
    };
  }
  if (preferredMode === ACCOUNT_EXECUTION_MODE.ERC_4337 && supports4337) {
    return {
      ok: true,
      mode: ACCOUNT_EXECUTION_MODE.ERC_4337,
      chainId: cid,
      reason: "ERC_4337_SUPPORTED",
    };
  }
  if (supports7702) {
    return {
      ok: true,
      mode: ACCOUNT_EXECUTION_MODE.EIP_7702,
      chainId: cid,
      reason: "EIP_7702_SUPPORTED",
    };
  }
  if (supports4337) {
    return {
      ok: true,
      mode: ACCOUNT_EXECUTION_MODE.ERC_4337,
      chainId: cid,
      reason: "ERC_4337_FALLBACK",
    };
  }
  return {
    ok: false,
    mode: ACCOUNT_EXECUTION_MODE.INTERACTIVE_WALLET,
    chainId: cid,
    reason: "UNSUPPORTED_ACCOUNT_MODE",
  };
}

export function validateEip7702Authorization({
  authorization,
  expectedChainId,
  expectedNonce = null,
  nowMs = Date.now(),
  allowWildcardChainId = false,
} = {}) {
  const reasons = [];
  if (!authorization || typeof authorization !== "object") {
    return { valid: false, reasons: ["MISSING_EIP7702_AUTHORIZATION"] };
  }

  const authChainId = Number(authorization.chainId ?? authorization.chain_id ?? -1);
  const targetChainId = Number(expectedChainId);
  const delegate = normalizeHex(authorization.address ?? authorization.delegateAddress);

  if (!delegate || !/^0x[0-9a-f]{40}$/.test(delegate)) {
    reasons.push("INVALID_DELEGATE_ADDRESS");
  }

  if (authChainId === 0 && !allowWildcardChainId) {
    reasons.push("WILDCARD_CHAIN_ID_FORBIDDEN");
  } else if (authChainId !== 0 && authChainId !== targetChainId) {
    reasons.push("AUTH_CHAIN_MISMATCH");
  }

  if (authorization.expiresAtMs != null && Number(nowMs) > Number(authorization.expiresAtMs)) {
    reasons.push("AUTH_EXPIRED");
  }

  if (expectedNonce != null && authorization.nonce != null) {
    const authNonce = toBigIntSafe(authorization.nonce, -1n);
    const reqNonce = toBigIntSafe(expectedNonce, -1n);
    if (authNonce < 0n || reqNonce < 0n || authNonce !== reqNonce) {
      reasons.push("AUTH_NONCE_MISMATCH");
    }
  }

  return {
    valid: reasons.length === 0,
    chainId: authChainId,
    delegate,
    reasons,
  };
}

export function buildHumanReadablePermissionSummary(policy = {}) {
  const chains = Array.isArray(policy.allowedChains) ? policy.allowedChains.join(", ") : "unspecified";
  const targets = Array.isArray(policy.allowedTargets) ? policy.allowedTargets.length : 0;
  const selectors = Array.isArray(policy.allowedSelectors) ? policy.allowedSelectors.length : 0;
  const tokens = Array.isArray(policy.allowedTokens) ? policy.allowedTokens.join(", ") : "any";
  const capWei = toBigIntSafe(policy.spendCapWei, 0n).toString();
  const windowStr = policy.validUntilMs
    ? `until ${new Date(Number(policy.validUntilMs)).toISOString()}`
    : "no expiry set";

  return [
    `Chains: ${chains}`,
    `Targets: ${targets} allowlisted contract(s)`,
    `Selectors: ${selectors} function(s)`,
    `Tokens: ${tokens}`,
    `Spend Cap: ${capWei} wei`,
    `Window: ${windowStr}`,
  ].join(" | ");
}

export function enforceSessionPermission({
  session,
  intent,
  spentSoFarWei = "0",
  nowMs = Date.now(),
} = {}) {
  const reasons = [];
  if (!session || typeof session !== "object") {
    return { allowed: false, reasons: ["MISSING_SESSION_KEY"] };
  }
  if (!intent || typeof intent !== "object") {
    return { allowed: false, reasons: ["MISSING_INTENT"] };
  }

  const now = Number(nowMs);
  if (session.revoked === true) {
    reasons.push("SESSION_REVOKED");
  }
  if (session.validFromMs != null && now < Number(session.validFromMs)) {
    reasons.push("SESSION_NOT_YET_VALID");
  }
  if (session.validUntilMs != null && now > Number(session.validUntilMs)) {
    reasons.push("SESSION_EXPIRED");
  }

  const intentChainId = Number(intent.chainId);
  const allowedChains = Array.isArray(session.allowedChains)
    ? session.allowedChains.map((c) => Number(c))
    : [];
  if (allowedChains.length > 0 && !allowedChains.includes(intentChainId)) {
    reasons.push("CHAIN_NOT_ALLOWED");
  }

  const target = normalizeHex(intent.to ?? intent.target);
  const allowedTargets = Array.isArray(session.allowedTargets)
    ? session.allowedTargets.map(normalizeHex)
    : [];
  if (allowedTargets.length > 0 && !allowedTargets.includes(target)) {
    reasons.push("TARGET_NOT_ALLOWED");
  }

  const selector = normalizeSelector(intent.selector ?? intent.data);
  const allowedSelectors = Array.isArray(session.allowedSelectors)
    ? session.allowedSelectors.map(normalizeSelector)
    : [];
  if (allowedSelectors.length > 0 && (!selector || !allowedSelectors.includes(selector))) {
    reasons.push("SELECTOR_NOT_ALLOWED");
  }

  if (intent.token) {
    const token = normalizeHex(intent.token);
    const allowedTokens = Array.isArray(session.allowedTokens)
      ? session.allowedTokens.map(normalizeHex)
      : [];
    if (allowedTokens.length > 0 && !allowedTokens.includes(token)) {
      reasons.push("TOKEN_NOT_ALLOWED");
    }
  }

  const amountWei = toBigIntSafe(intent.valueWei ?? intent.amountInWei, 0n);
  const spentWei = toBigIntSafe(spentSoFarWei, 0n);
  if (session.spendCapWei != null) {
    const capWei = toBigIntSafe(session.spendCapWei, 0n);
    if (spentWei + amountWei > capWei) {
      reasons.push("SESSION_SPEND_CAP_EXCEEDED");
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    remainingCapWei:
      session.spendCapWei != null
        ? (toBigIntSafe(session.spendCapWei, 0n) - spentWei).toString()
        : null,
  };
}

export function planChainGasStrategy({
  chainId,
  nativeBalanceWei = "0",
  estimatedNativeGasWei = "0",
  paymasterAvailable = false,
  paymasterSponsored = false,
  preferPaymaster = true,
} = {}) {
  const cid = Number(chainId);
  const balWei = toBigIntSafe(nativeBalanceWei, 0n);
  const gasWei = toBigIntSafe(estimatedNativeGasWei, 0n);

  if (preferPaymaster && paymasterAvailable && paymasterSponsored) {
    return {
      ok: true,
      chainId: cid,
      strategy: GAS_STRATEGY.PAYMASTER_SPONSORED,
      paymasterUsed: true,
      fallbackUsed: false,
      reasons: [],
    };
  }

  if (balWei >= gasWei) {
    return {
      ok: true,
      chainId: cid,
      strategy: GAS_STRATEGY.NATIVE_GAS,
      paymasterUsed: false,
      fallbackUsed: preferPaymaster && paymasterAvailable && !paymasterSponsored,
      reasons:
        preferPaymaster && paymasterAvailable && !paymasterSponsored
          ? ["PAYMASTER_NOT_SPONSORING_FALLBACK_NATIVE"]
          : [],
    };
  }

  return {
    ok: false,
    chainId: cid,
    strategy: GAS_STRATEGY.FALLBACK_APPROVAL,
    paymasterUsed: false,
    fallbackUsed: true,
    reasons: ["INSUFFICIENT_NATIVE_GAS_AND_NO_SPONSORSHIP"],
  };
}

export function evaluateLegSessionGuard({
  chainId,
  intent,
  session,
  authorization = null,
  expectedAuthNonce = null,
  allowWildcardChainId = false,
  chainCapabilities = {},
  preferredMode = null,
  spentSoFarWei = "0",
  gasPlanInput = {},
  nowMs = Date.now(),
} = {}) {
  const cid = Number(intent?.chainId ?? chainId);
  const accountMode = resolveChainAccountMode({
    chainId: cid,
    chainCapabilities,
    preferredMode,
  });

  const reasons = [];
  if (!accountMode.ok) {
    reasons.push(accountMode.reason);
  }

  let authCheck = { valid: true, reasons: [] };
  if (accountMode.mode === ACCOUNT_EXECUTION_MODE.EIP_7702 || authorization != null) {
    authCheck = validateEip7702Authorization({
      authorization,
      expectedChainId: cid,
      expectedNonce: expectedAuthNonce,
      nowMs,
      allowWildcardChainId,
    });
    if (!authCheck.valid) {
      reasons.push(...authCheck.reasons);
    }
  }

  const permCheck = enforceSessionPermission({
    session,
    intent: { ...intent, chainId: cid },
    spentSoFarWei,
    nowMs,
  });
  if (!permCheck.allowed) {
    reasons.push(...permCheck.reasons);
  }

  const gasStrategy = planChainGasStrategy({
    chainId: cid,
    ...gasPlanInput,
  });
  if (!gasStrategy.ok) {
    reasons.push(...gasStrategy.reasons);
  }

  const uniqueReasons = Array.from(new Set(reasons));
  return {
    allowed: uniqueReasons.length === 0,
    chainId: cid,
    accountMode,
    authorization: authCheck,
    permission: permCheck,
    gasStrategy,
    reasons: uniqueReasons,
  };
}
