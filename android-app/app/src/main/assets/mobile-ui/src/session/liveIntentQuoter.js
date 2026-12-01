const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function pickFirstString(obj, keys) {
  if (!obj || typeof obj !== "object") return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function normalizeWeiString(val, fallback = "0") {
  if (val === undefined || val === null || val === "") return fallback;
  const str = String(val).trim();
  if (/^0x[0-9a-fA-F]+$/i.test(str)) {
    return BigInt(str).toString(10);
  }
  if (/^\d+$/.test(str)) {
    return BigInt(str).toString(10);
  }
  throw new Error(`Invalid wei amount: ${str}`);
}

export function normalizeIntentQuoteResponse(raw, { defaultSolver = "http-intent-quoter" } = {}) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Intent quote response must be a JSON object");
  }

  const txObj =
    raw.transactionRequest && typeof raw.transactionRequest === "object"
      ? raw.transactionRequest
      : raw.tx && typeof raw.tx === "object"
        ? raw.tx
        : raw;

  const estimateObj =
    raw.estimate && typeof raw.estimate === "object" ? raw.estimate : raw;

  const settlementContract = pickFirstString(txObj, [
    "settlementContract",
    "to",
    "contractAddress",
    "target",
  ]) || pickFirstString(raw, ["settlementContract", "to"]);

  const calldata = pickFirstString(txObj, ["calldata", "data"]) || pickFirstString(raw, ["calldata", "data"]);

  if (!settlementContract || !HEX_ADDR_RE.test(settlementContract)) {
    throw new Error("Intent quote missing a valid settlementContract or to address");
  }
  if (!calldata || !/^0x[0-9a-fA-F]+$/.test(calldata)) {
    throw new Error("Intent quote missing valid hex calldata");
  }

  const rawOut =
    pickFirstString(estimateObj, [
      "expectedAmountOutWei",
      "toAmountMin",
      "amountOut",
      "outputAmount",
    ]) ||
    pickFirstString(raw, [
      "expectedAmountOutWei",
      "toAmountMin",
      "amountOut",
      "outputAmount",
    ]);

  if (!rawOut) {
    throw new Error("Intent quote missing expected output amount");
  }

  const rawNativeValue =
    pickFirstString(txObj, ["nativeValueWei", "value"]) ||
    pickFirstString(raw, ["nativeValueWei", "value"]) ||
    "0";

  const intentId =
    pickFirstString(raw, ["intentId", "id", "orderId", "requestId"]) || null;

  const solver =
    pickFirstString(raw, ["solver", "provider", "tool"]) || defaultSolver;

  return {
    intentId,
    solver,
    settlementContract,
    calldata,
    nativeValueWei: normalizeWeiString(rawNativeValue, "0"),
    expectedAmountOutWei: normalizeWeiString(rawOut),
  };
}

export function createHttpIntentQuoter({
  endpointUrl,
  fetchFn = globalThis.fetch,
  headers = {},
  timeoutMs = 8000,
  provider = "erc7683-http",
} = {}) {
  if (typeof endpointUrl !== "string" || endpointUrl.trim().length === 0) {
    throw new Error("createHttpIntentQuoter requires a non-empty endpointUrl");
  }
  if (typeof fetchFn !== "function") {
    throw new Error("createHttpIntentQuoter requires a fetch implementation");
  }

  async function quoteCrossWalletIntent(request) {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;

    const res = await fetchFn(endpointUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({
        provider,
        ...request,
      }),
      signal,
    });

    if (!res || !res.ok) {
      const status = res ? res.status : "unknown";
      throw new Error(`Intent quoter HTTP request failed with status ${status}`);
    }

    const payload = await res.json();
    return normalizeIntentQuoteResponse(payload, { defaultSolver: provider });
  }

  return {
    quoteCrossWalletIntent,
  };
}
