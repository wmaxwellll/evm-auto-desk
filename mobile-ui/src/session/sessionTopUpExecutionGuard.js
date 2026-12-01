function normAddr(addr) {
  return String(addr || "").trim().toLowerCase();
}

function normSelector(sel) {
  const s = String(sel || "").trim().toLowerCase();
  return s.startsWith("0x") ? s : `0x${s}`;
}

export function evaluateSessionTopUpScope({
  item = {},
  session = null,
  chainCapabilities = {},
  nowMs = Date.now(),
} = {}) {
  const ts = Number(nowMs);
  const chainId = Number(item.chainId);
  const target = normAddr(item.target);
  const selector = normSelector(item.selector || "0x00000000");
  const amountRaw = BigInt(String(item.amountRaw ?? "0"));

  const allowedChains = Array.isArray(session?.allowedChains)
    ? session.allowedChains.map(Number)
    : [];
  if (!Number.isFinite(chainId) || (allowedChains.length > 0 && !allowedChains.includes(chainId))) {
    return { ok: false, reason: "CHAIN_NOT_ALLOWED", detail: { chainId, allowedChains } };
  }

  const capForChain = chainCapabilities[chainId] || chainCapabilities[String(chainId)] || null;
  if (capForChain && capForChain.eip7702Supported === false && item.requireEip7702 !== false) {
    return { ok: false, reason: "EIP7702_UNSUPPORTED", detail: { chainId } };
  }

  if (!session || typeof session !== "object") {
    return { ok: false, reason: "SESSION_MISSING", detail: { chainId } };
  }

  if (session.revoked === true) {
    return { ok: false, reason: "SESSION_REVOKED", detail: { sessionId: session.id || null } };
  }

  const expiresAtMs = Number(session.expiresAtMs ?? 0);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= ts) {
    return { ok: false, reason: "SESSION_EXPIRED", detail: { expiresAtMs, nowMs: ts } };
  }

  const allowedTargets = Array.isArray(session.allowedTargets)
    ? session.allowedTargets.map(normAddr)
    : [];
  if (!target || (allowedTargets.length > 0 && !allowedTargets.includes(target))) {
    return { ok: false, reason: "TARGET_NOT_ALLOWED", detail: { target, allowedTargets } };
  }

  const allowedSelectors = Array.isArray(session.allowedSelectors)
    ? session.allowedSelectors.map(normSelector)
    : [];
  if (allowedSelectors.length > 0 && !allowedSelectors.includes(selector)) {
    return { ok: false, reason: "SELECTOR_NOT_ALLOWED", detail: { selector, allowedSelectors } };
  }

  if (session.spendCapRaw !== undefined && session.spendCapRaw !== null) {
    const cap = BigInt(String(session.spendCapRaw));
    const spent = BigInt(String(session.spentRaw ?? "0"));
    const remaining = cap > spent ? cap - spent : 0n;
    if (amountRaw > remaining) {
      return {
        ok: false,
        reason: "SPEND_CAP_EXCEEDED",
        detail: {
          amountRaw: amountRaw.toString(),
          remainingRaw: remaining.toString(),
        },
      };
    }
  }

  return {
    ok: true,
    reason: "AUTHORIZED",
    detail: {
      chainId,
      target,
      selector,
      amountRaw: amountRaw.toString(),
      standard: capForChain?.erc7579Enabled ? "EIP-7702+ERC-7579" : "ERC-7579",
    },
  };
}

export function createSessionTopUpExecutionGuard({
  deckState,
  getSession,
  getChainCapabilities = () => ({}),
  executeTopUp,
} = {}) {
  if (!deckState || typeof deckState.enqueueFallbackItem !== "function") {
    throw new Error("deckState with enqueueFallbackItem() is required");
  }
  if (typeof executeTopUp !== "function") {
    throw new Error("executeTopUp function is required");
  }

  async function guardAndExecute(item, context = {}) {
    const nowMs = Number(context.nowMs ?? Date.now());
    const session = typeof getSession === "function" ? await getSession(item, context) : null;
    const chainCapabilities =
      typeof getChainCapabilities === "function"
        ? await getChainCapabilities(item, context)
        : {};

    const check = evaluateSessionTopUpScope({
      item,
      session,
      chainCapabilities,
      nowMs,
    });

    if (!check.ok) {
      const fallbackItem = {
        id: `fb-scope-${item.ruleId || "rule"}-${nowMs}`,
        source: "SESSION_SCOPE_GUARD",
        ruleId: item.ruleId || null,
        chainId: item.chainId ?? null,
        asset: item.asset ?? null,
        amountRaw: String(item.amountRaw ?? "0"),
        target: item.target ?? null,
        selector: item.selector ?? null,
        reason: check.reason,
        detail: check.detail,
      };
      deckState.enqueueFallbackItem(fallbackItem, nowMs);
      return {
        executed: false,
        routedToFallback: true,
        reason: check.reason,
        detail: check.detail,
        fallbackItem,
      };
    }

    const executionResult = await executeTopUp(item, {
      ...context,
      nowMs,
      session,
      scopeCheck: check,
    });

    return {
      executed: true,
      routedToFallback: false,
      reason: check.reason,
      detail: check.detail,
      result: executionResult,
    };
  }

  return { guardAndExecute, evaluateSessionTopUpScope };
}
