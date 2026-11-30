const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function normalizeAddr(val) {
  return typeof val === "string" ? val.trim().toLowerCase() : "";
}

function normalizeSelector(data) {
  if (typeof data !== "string") return "";
  const clean = data.trim().toLowerCase();
  return /^0x[0-9a-fA-F]{8}/.test(clean) ? clean.slice(0, 10) : "";
}

export function evaluateSessionScope({
  session = null,
  chainId,
  target,
  data = "0x",
  amountWei = "0",
  nowMs = Date.now(),
} = {}) {
  const reasons = [];

  if (!session || typeof session !== "object") {
    return { eligible: false, reasons: ["MISSING_SESSION"] };
  }
  if (session.revoked) {
    reasons.push("SESSION_REVOKED");
  }
  if (session.unattendedAllowed === false) {
    reasons.push("UNATTENDED_NOT_ALLOWED");
  }
  if (session.expiresAtMs !== undefined && session.expiresAtMs !== null && Number(nowMs) > Number(session.expiresAtMs)) {
    reasons.push("SESSION_EXPIRED");
  }

  const cid = Number(chainId);
  if (Array.isArray(session.allowedChainIds) && session.allowedChainIds.length > 0) {
    const allowedChains = session.allowedChainIds.map(Number);
    if (!allowedChains.includes(cid)) {
      reasons.push("CHAIN_NOT_ALLOWED");
    }
  }

  const normTarget = normalizeAddr(target);
  if (!HEX_ADDR_RE.test(normTarget)) {
    reasons.push("INVALID_TARGET_ADDRESS");
  } else if (Array.isArray(session.allowedTargets) && session.allowedTargets.length > 0) {
    const allowedTargets = session.allowedTargets.map(normalizeAddr);
    if (!allowedTargets.includes(normTarget)) {
      reasons.push("TARGET_NOT_ALLOWED");
    }
  }

  const selector = normalizeSelector(data);
  if (Array.isArray(session.allowedSelectors) && session.allowedSelectors.length > 0) {
    const allowedSelectors = session.allowedSelectors.map((s) => String(s || "").trim().toLowerCase());
    if (!selector || !allowedSelectors.includes(selector)) {
      reasons.push("SELECTOR_NOT_ALLOWED");
    }
  }

  let requestedWei = 0n;
  try {
    requestedWei = BigInt(String(amountWei ?? "0"));
  } catch {
    reasons.push("INVALID_AMOUNT_WEI");
  }

  if (session.maxSpendWei !== undefined && session.maxSpendWei !== null) {
    try {
      const capWei = BigInt(String(session.maxSpendWei));
      const spentWei = BigInt(String(session.spentWei ?? "0"));
      if (spentWei + requestedWei > capWei) {
        reasons.push("SPEND_CAP_EXCEEDED");
      }
    } catch {
      reasons.push("INVALID_SPEND_CAP");
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons,
  };
}

export function createUnattendedRuleRunner({
  intentRouter = null,
  sessionsById = {},
  onInteractiveFallback = null,
  nowFn = () => Date.now(),
} = {}) {
  const processedKeys = new Set();
  const pendingFallback = [];
  let tickCount = 0;

  function buildIdempotencyKey(rule, tickId, actionIndex = 0) {
    if (rule.idempotencyKey) return String(rule.idempotencyKey);
    const windowBucket = rule.windowBucket ?? tickId;
    return `${rule.id || "rule"}:${rule.sourceChainId || 0}:${rule.destinationChainId || 0}:${rule.amountInWei || "0"}:${windowBucket}:${actionIndex}`;
  }

  async function runTick({ rules = [], tickId = null, sessionsOverride = null } = {}) {
    tickCount += 1;
    const activeTickId = tickId || `tick-${tickCount}`;
    const nowMs = Number(nowFn());
    const activeSessions = sessionsOverride || sessionsById;
    const outcomes = [];

    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (!rule || rule.enabled === false) {
        outcomes.push({ ruleId: rule?.id || `idx-${i}`, status: "SKIPPED_DISABLED" });
        continue;
      }

      const key = buildIdempotencyKey(rule, activeTickId, i);
      if (processedKeys.has(key)) {
        outcomes.push({
          ruleId: rule.id || `idx-${i}`,
          idempotencyKey: key,
          status: "SKIPPED_DUPLICATE",
        });
        continue;
      }

      const session =
        rule.session ||
        activeSessions[rule.sourceSessionId] ||
        activeSessions[rule.sessionId] ||
        null;

      const scope = evaluateSessionScope({
        session,
        chainId: rule.sourceChainId,
        target: rule.target || rule.inputToken,
        data: rule.data || "0x",
        amountWei: rule.amountInWei ?? "0",
        nowMs,
      });

      if (!scope.eligible || rule.requireInteractiveFallback) {
        const fallbackItem = {
          idempotencyKey: key,
          tickId: activeTickId,
          createdAtMs: nowMs,
          status: "PENDING_INTERACTIVE_APPROVAL",
          reasons: rule.requireInteractiveFallback
            ? [...scope.reasons, "EXPLICIT_INTERACTIVE_FALLBACK"]
            : scope.reasons,
          rule,
        };
        pendingFallback.push(fallbackItem);
        processedKeys.add(key);

        if (typeof onInteractiveFallback === "function") {
          await onInteractiveFallback(fallbackItem);
        }

        outcomes.push({
          ruleId: rule.id,
          idempotencyKey: key,
          status: "PENDING_INTERACTIVE_APPROVAL",
          reasons: fallbackItem.reasons,
        });
        continue;
      }

      if (!intentRouter || typeof intentRouter.executeCrossWalletTrade !== "function") {
        throw new Error("createUnattendedRuleRunner requires intentRouter.executeCrossWalletTrade");
      }

      const result = await intentRouter.executeCrossWalletTrade({
        sourceSessionId: rule.sourceSessionId,
        destinationSessionId: rule.destinationSessionId,
        sourceChainId: rule.sourceChainId,
        destinationChainId: rule.destinationChainId,
        inputToken: rule.inputToken,
        outputToken: rule.outputToken,
        amountInWei: rule.amountInWei,
        minAmountOutWei: rule.minAmountOutWei ?? "0",
        deadlineSec: rule.deadlineSec ?? 300,
        requireUnattended: true,
        nowMs,
      });

      processedKeys.add(key);
      outcomes.push({
        ruleId: rule.id,
        idempotencyKey: key,
        status: "EXECUTED_UNATTENDED",
        result,
      });
    }

    return {
      tickId: activeTickId,
      tickCount,
      nowMs,
      outcomes,
      pendingFallbackCount: pendingFallback.length,
    };
  }

  function listPendingFallback() {
    return pendingFallback.map((item) => ({ ...item, reasons: [...item.reasons] }));
  }

  return {
    runTick,
    listPendingFallback,
    hasProcessed: (key) => processedKeys.has(key),
  };
}
