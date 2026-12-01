import {
  computeMinimumOutWei,
  encodeExactInputSingleCalldata,
} from "./swapCalldataEncoder.js";

const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function assertValidAddress(addr, label) {
  if (typeof addr !== "string" || !HEX_ADDR_RE.test(addr.trim())) {
    throw new Error(`Invalid ${label}: ${String(addr)}`);
  }
  return addr.trim();
}

export async function fetchSwapQuoteAndCalldata({
  chainId,
  tokenIn,
  tokenOut,
  fee = 3000,
  recipient,
  amountInWei,
  slippageBps = 50,
  maxAllowedSlippageBps = 500,
  sqrtPriceLimitX96 = "0",
  quoteEndpointUrl = null,
  quoteProviderFn = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
} = {}) {
  const validTokenIn = assertValidAddress(tokenIn, "tokenIn");
  const validTokenOut = assertValidAddress(tokenOut, "tokenOut");
  const validRecipient = assertValidAddress(recipient, "recipient");

  const amountInBig = BigInt(String(amountInWei ?? "0"));
  if (amountInBig <= 0n) {
    throw new Error("amountInWei must be greater than 0");
  }

  let rawQuote = null;

  if (typeof quoteProviderFn === "function") {
    rawQuote = await quoteProviderFn({
      chainId,
      tokenIn: validTokenIn,
      tokenOut: validTokenOut,
      fee,
      recipient: validRecipient,
      amountInWei: amountInBig.toString(),
      slippageBps,
    });
  } else if (quoteEndpointUrl) {
    if (typeof fetchImpl !== "function") {
      throw new Error("No fetch implementation available for DEX quote request");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || 8_000);
    try {
      const url = new URL(String(quoteEndpointUrl));
      if (chainId !== undefined && chainId !== null) url.searchParams.set("chainId", String(chainId));
      url.searchParams.set("tokenIn", validTokenIn);
      url.searchParams.set("tokenOut", validTokenOut);
      url.searchParams.set("fee", String(fee));
      url.searchParams.set("amountInWei", amountInBig.toString());

      const res = await fetchImpl(url.toString(), {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!res || !res.ok) {
        throw new Error(`DEX quote request failed with status ${res ? res.status : "unknown"}`);
      }
      rawQuote = await res.json();
    } finally {
      clearTimeout(timer);
    }
  } else {
    throw new Error("Provide either quoteProviderFn or quoteEndpointUrl to fetch a DEX quote");
  }

  const expectedOutRaw =
    rawQuote?.expectedOutWei ??
    rawQuote?.amountOutWei ??
    rawQuote?.buyAmountWei ??
    rawQuote?.outAmount ??
    null;

  if (expectedOutRaw === null || expectedOutRaw === undefined) {
    throw new Error("DEX quote response missing expectedOutWei");
  }

  const expectedOutWei = BigInt(String(expectedOutRaw)).toString();
  const minOutWei = computeMinimumOutWei({
    expectedOutWei,
    slippageBps,
    maxAllowedSlippageBps,
  });

  const encoded = encodeExactInputSingleCalldata({
    tokenIn: validTokenIn,
    tokenOut: validTokenOut,
    fee: rawQuote?.fee ?? fee,
    recipient: validRecipient,
    amountInWei: amountInBig.toString(),
    expectedOutWei,
    slippageBps,
    maxAllowedSlippageBps,
    sqrtPriceLimitX96: rawQuote?.sqrtPriceLimitX96 ?? sqrtPriceLimitX96,
  });

  return {
    chainId: chainId ?? rawQuote?.chainId ?? null,
    source: rawQuote?.source || (typeof quoteProviderFn === "function" ? "custom_provider" : "http_quote_api"),
    tokenIn: validTokenIn,
    tokenOut: validTokenOut,
    fee: rawQuote?.fee ?? fee,
    recipient: validRecipient,
    amountInWei: amountInBig.toString(),
    expectedOutWei,
    minOutWei,
    slippageBps: Number(slippageBps),
    maxAllowedSlippageBps: Number(maxAllowedSlippageBps),
    calldata: encoded.calldata,
  };
}
