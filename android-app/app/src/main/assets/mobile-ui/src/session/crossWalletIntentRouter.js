const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function assertValidAddress(addr, label) {
  if (typeof addr !== "string" || !HEX_ADDR_RE.test(addr.trim())) {
    throw new Error(`${label} must be a valid 20-byte EVM address`);
  }
  return addr.trim();
}

function resolveSessionRecord(stage1Bridge, sessionId) {
  const adapter = stage1Bridge?.adapter;
  if (!adapter || !sessionId) return null;

  if (typeof adapter.getSession === "function") {
    const found = adapter.getSession(sessionId);
    if (found) return found;
  }

  if (adapter.sessions instanceof Map) {
    if (adapter.sessions.has(sessionId)) return adapter.sessions.get(sessionId);
  } else if (adapter.sessions && typeof adapter.sessions === "object") {
    if (Object.prototype.hasOwnProperty.call(adapter.sessions, sessionId)) {
      return adapter.sessions[sessionId];
    }
  }

  if (typeof adapter.listSessions === "function") {
    const all = adapter.listSessions();
    if (Array.isArray(all)) {
      const match = all.find((s) => s && (s.sessionId === sessionId || s.id === sessionId));
      if (match) return match;
    }
  }

  const cap =
    typeof stage1Bridge.getSessionCapability === "function"
      ? stage1Bridge.getSessionCapability(sessionId)
      : null;

  if (cap) {
    return {
      sessionId,
      status: "active",
      accounts: Array.isArray(cap.accounts) ? cap.accounts : [],
      chainIds: cap.chainId ? [cap.chainId] : [],
      sessionMetadata: {
        unattendedEligible: Boolean(cap.unattendedEligible),
        executionMode: cap.mode || null,
      },
    };
  }

  return null;
}

export function createCrossWalletIntentRouter({
  stage1Bridge,
  intentQuoter,
  onInteractiveApprovalPrompt = null,
  nowFn = () => Date.now(),
} = {}) {
  if (!stage1Bridge || typeof stage1Bridge.dispatchAutomatedAction !== "function") {
    throw new Error("createCrossWalletIntentRouter requires a stage1Bridge");
  }
  if (!intentQuoter || typeof intentQuoter.quoteCrossWalletIntent !== "function") {
    throw new Error("createCrossWalletIntentRouter requires an intentQuoter with quoteCrossWalletIntent()");
  }

  async function executeCrossWalletTrade({
    sourceSessionId,
    destinationSessionId,
    sourceChainId,
    destinationChainId,
    inputToken,
    outputToken,
    amountInWei,
    minAmountOutWei,
    deadlineSec = 300,
    nowMs = nowFn(),
    requireUnattended = false,
  }) {
    const srcSession = resolveSessionRecord(stage1Bridge, sourceSessionId);
    const dstSession = resolveSessionRecord(stage1Bridge, destinationSessionId);

    if (!srcSession || srcSession.status !== "active") {
      throw new Error(`Source session ${sourceSessionId} is missing or inactive`);
    }
    if (!dstSession || dstSession.status !== "active") {
      throw new Error(`Destination session ${destinationSessionId} is missing or inactive`);
    }

    const srcCapability =
      typeof stage1Bridge.getSessionCapability === "function"
        ? stage1Bridge.getSessionCapability(sourceSessionId)
        : null;

    const unattendedEligible = Boolean(
      srcCapability?.unattendedEligible ?? srcSession.sessionMetadata?.unattendedEligible ?? false
    );

    if (!unattendedEligible && requireUnattended) {
      throw new Error(
        `Source session ${sourceSessionId} (${srcCapability?.mode || "MANUAL_WALLETCONNECT_FALLBACK"}) does not support unattended execution`
      );
    }

    const executionRoute = unattendedEligible
      ? "UNATTENDED_SESSION_EXECUTION"
      : "INTERACTIVE_WALLETCONNECT_FALLBACK";

    const sourceWallet = assertValidAddress(srcSession.accounts?.[0], "sourceWallet");
    const destinationWallet = assertValidAddress(dstSession.accounts?.[0], "destinationWallet");
    const cleanInputToken = assertValidAddress(inputToken, "inputToken");
    const cleanOutputToken = assertValidAddress(outputToken, "outputToken");

    if (BigInt(amountInWei) <= 0n) {
      throw new Error("amountInWei must be greater than 0");
    }

    const quote = await intentQuoter.quoteCrossWalletIntent({
      sourceChainId: Number(sourceChainId),
      destinationChainId: Number(destinationChainId),
      sourceWallet,
      destinationWallet,
      inputToken: cleanInputToken,
      outputToken: cleanOutputToken,
      amountInWei: String(amountInWei),
      minAmountOutWei: String(minAmountOutWei),
      deadlineUnixSec: Math.floor(nowMs / 1000) + Number(deadlineSec),
    });

    if (!quote || !quote.settlementContract || !quote.calldata) {
      throw new Error("Intent quoter returned an incomplete settlement payload");
    }
    if (BigInt(quote.expectedAmountOutWei || "0") < BigInt(minAmountOutWei)) {
      throw new Error(
        `Intent quote output (${quote.expectedAmountOutWei}) is below minAmountOutWei (${minAmountOutWei})`
      );
    }

    const settlementContract = assertValidAddress(quote.settlementContract, "settlementContract");

    if (!unattendedEligible && typeof onInteractiveApprovalPrompt === "function") {
      const promptDecision = await onInteractiveApprovalPrompt({
        sourceSessionId,
        destinationSessionId,
        sourceWallet,
        destinationWallet,
        sourceChainId: Number(sourceChainId),
        destinationChainId: Number(destinationChainId),
        settlementContract,
        amountInWei: String(amountInWei),
        expectedAmountOutWei: String(quote.expectedAmountOutWei),
      });
      if (promptDecision && promptDecision.approved === false) {
        throw new Error(`Interactive WalletConnect approval declined for session ${sourceSessionId}`);
      }
    }

    const receipt = await stage1Bridge.dispatchAutomatedAction({
      sessionId: sourceSessionId,
      nowMs,
      allowInteractiveFallback: !unattendedEligible,
      tx: {
        to: settlementContract,
        data: quote.calldata,
        valueWei: String(quote.nativeValueWei || "0"),
      },
    });

    return {
      mode: "CROSS_WALLET_INTENT_SETTLEMENT",
      executionRoute,
      unattended: unattendedEligible,
      intentId: quote.intentId || null,
      solver: quote.solver || "erc7683-solver",
      sourceSessionId,
      destinationSessionId,
      sourceWallet,
      destinationWallet,
      sourceChainId: Number(sourceChainId),
      destinationChainId: Number(destinationChainId),
      amountInWei: String(amountInWei),
      expectedAmountOutWei: String(quote.expectedAmountOutWei),
      receipt,
    };
  }

  return {
    executeCrossWalletTrade,
  };
}
