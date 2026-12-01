export function buildTopUpIdempotencyKey(item = {}, nowMs = Date.now(), bucketMs = 10_000) {
  const ruleId = String(item.ruleId || "unknown-rule");
  const chainId = Number(item.chainId ?? 0);
  const amountRaw = String(item.amountRaw ?? "0");
  const safeBucket = Math.max(1, Number(bucketMs) || 10_000);
  const bucket = Math.floor(Number(nowMs) / safeBucket);
  return `topup:${ruleId}:${chainId}:${amountRaw}:${bucket}`;
}

export function createScopedTopUpExecutor({
  guard,
  bundlerTransport = null,
  reownTransport = null,
  preferredMode = "BUNDLER",
  recordReceipt = null,
  idempotencyBucketMs = 10_000,
} = {}) {
  if (!guard || typeof guard.guardAndExecute !== "function") {
    throw new Error("guard with guardAndExecute() is required");
  }

  const receipts = [];

  async function writeReceipt(entry) {
    receipts.push(entry);
    if (typeof recordReceipt === "function") {
      await recordReceipt(entry);
    }
    return entry;
  }

  async function submitViaTransport(mode, item, context) {
    const normalizedMode = String(mode || preferredMode || "BUNDLER").toUpperCase();

    if (normalizedMode === "BUNDLER") {
      if (!bundlerTransport || typeof bundlerTransport.sendUserOperation !== "function") {
        throw new Error("BUNDLER_TRANSPORT_UNAVAILABLE");
      }
      const res = await bundlerTransport.sendUserOperation(item, context);
      return {
        transport: "BUNDLER",
        txHash: res?.userOpHash || res?.txHash || res?.hash || null,
        raw: res,
      };
    }

    if (normalizedMode === "REOWN_WALLETCONNECT" || normalizedMode === "REOWN" || normalizedMode === "WALLETCONNECT") {
      if (!reownTransport || typeof reownTransport.sendTransaction !== "function") {
        throw new Error("REOWN_TRANSPORT_UNAVAILABLE");
      }
      const res = await reownTransport.sendTransaction(item, context);
      return {
        transport: "REOWN_WALLETCONNECT",
        txHash: res?.txHash || res?.hash || null,
        raw: res,
      };
    }

    throw new Error(`UNSUPPORTED_TRANSPORT_MODE:${normalizedMode}`);
  }

  async function executeScopedTopUp(item, context = {}) {
    const nowMs = Number(context.nowMs ?? Date.now());
    const idempotencyKey =
      context.idempotencyKey || buildTopUpIdempotencyKey(item, nowMs, idempotencyBucketMs);

    const guardRes = await guard.guardAndExecute(item, {
      ...context,
      nowMs,
      idempotencyKey,
    });

    if (!guardRes.executed) {
      const fallbackReceipt = await writeReceipt({
        idempotencyKey,
        ruleId: item.ruleId || null,
        chainId: item.chainId ?? null,
        asset: item.asset ?? null,
        amountRaw: String(item.amountRaw ?? "0"),
        status: "ROUTED_TO_FALLBACK",
        reason: guardRes.reason,
        fallbackId: guardRes.fallbackItem?.id || null,
        atMs: nowMs,
      });

      return {
        ok: false,
        submitted: false,
        routedToFallback: true,
        reason: guardRes.reason,
        idempotencyKey,
        receipt: fallbackReceipt,
      };
    }

    const mode = context.transportMode || preferredMode;
    try {
      const subRes = await submitViaTransport(mode, item, {
        ...context,
        nowMs,
        idempotencyKey,
        session: guardRes.session,
      });

      const confirmedReceipt = await writeReceipt({
        idempotencyKey,
        ruleId: item.ruleId || null,
        chainId: item.chainId ?? null,
        asset: item.asset ?? null,
        amountRaw: String(item.amountRaw ?? "0"),
        transport: subRes.transport,
        txHash: subRes.txHash,
        status: "SUBMITTED",
        atMs: nowMs,
      });

      return {
        ok: true,
        submitted: true,
        routedToFallback: false,
        transport: subRes.transport,
        txHash: subRes.txHash,
        idempotencyKey,
        receipt: confirmedReceipt,
      };
    } catch (err) {
      const failedReceipt = await writeReceipt({
        idempotencyKey,
        ruleId: item.ruleId || null,
        chainId: item.chainId ?? null,
        asset: item.asset ?? null,
        amountRaw: String(item.amountRaw ?? "0"),
        transport: String(mode || preferredMode).toUpperCase(),
        status: "FAILED",
        error: err?.message || String(err),
        atMs: nowMs,
      });

      return {
        ok: false,
        submitted: false,
        routedToFallback: false,
        error: err?.message || String(err),
        idempotencyKey,
        receipt: failedReceipt,
      };
    }
  }

  return {
    executeScopedTopUp,
    getReceipts: () => [...receipts],
  };
}
