const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function normalizeHexData(val) {
  if (typeof val !== "string" || !/^0x[0-9a-fA-F]*$/.test(val.trim())) {
    throw new Error("Expected valid 0x-prefixed hex calldata");
  }
  return val.trim();
}

function normalizeHexValue(val) {
  if (val === undefined || val === null || val === "") return "0x0";
  const str = String(val).trim();
  if (/^0x[0-9a-fA-F]+$/i.test(str)) {
    return "0x" + BigInt(str).toString(16);
  }
  if (/^\d+$/.test(str)) {
    return "0x" + BigInt(str).toString(16);
  }
  throw new Error(`Invalid native value: ${str}`);
}

export function createHttpRpcBundlerTransport({
  rpcUrlByChain = {},
  bundlerUrlByChain = {},
  entryPointByChain = {},
  fetchFn = globalThis.fetch,
  headers = {},
  timeoutMs = 8000,
} = {}) {
  if (typeof fetchFn !== "function") {
    throw new Error("createHttpRpcBundlerTransport requires a fetch implementation");
  }

  let rpcId = 0;

  async function jsonRpcCall(url, method, params = []) {
    if (typeof url !== "string" || url.trim().length === 0) {
      throw new Error(`Missing endpoint URL for JSON-RPC method ${method}`);
    }

    rpcId += 1;
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;

    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId,
        method,
        params,
      }),
      signal,
    });

    if (!res || !res.ok) {
      const status = res ? res.status : "unknown";
      throw new Error(`JSON-RPC ${method} failed with HTTP status ${status}`);
    }

    const payload = await res.json();
    if (payload && payload.error) {
      const msg = payload.error.message || JSON.stringify(payload.error);
      throw new Error(`JSON-RPC ${method} error: ${msg}`);
    }

    return payload?.result;
  }

  function resolveRpcUrl(chainId) {
    return rpcUrlByChain[Number(chainId)] || rpcUrlByChain[String(chainId)] || null;
  }

  function resolveBundlerUrl(chainId) {
    return (
      bundlerUrlByChain[Number(chainId)] ||
      bundlerUrlByChain[String(chainId)] ||
      resolveRpcUrl(chainId)
    );
  }

  function resolveEntryPoint(chainId) {
    const ep =
      entryPointByChain[Number(chainId)] ||
      entryPointByChain[String(chainId)] ||
      "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
    if (!HEX_ADDR_RE.test(ep)) {
      throw new Error(`Invalid ERC-4337 EntryPoint address for chain ${chainId}`);
    }
    return ep;
  }

  async function sendUserOperation({ sessionId, mode, chainId, tx }) {
    const cid = Number(chainId);
    const bundlerUrl = resolveBundlerUrl(cid);
    const entryPoint = resolveEntryPoint(cid);

    if (!tx || typeof tx.to !== "string" || !HEX_ADDR_RE.test(tx.to.trim())) {
      throw new Error("UserOperation target address (tx.to) must be a valid 20-byte EVM address");
    }

    const userOp = {
      sender: tx.sender || tx.to.trim(),
      to: tx.to.trim(),
      data: normalizeHexData(tx.data || "0x"),
      value: normalizeHexValue(tx.valueWei ?? tx.value ?? "0"),
      sessionId,
      mode,
    };

    const userOpHash = await jsonRpcCall(bundlerUrl, "eth_sendUserOperation", [
      userOp,
      entryPoint,
    ]);

    return {
      userOpHash,
      txHash: typeof userOpHash === "string" ? userOpHash : null,
      chainId: cid,
      entryPoint,
      mode,
    };
  }

  async function getUserOperationReceipt(chainId, userOpHash) {
    const cid = Number(chainId);
    const bundlerUrl = resolveBundlerUrl(cid);
    return jsonRpcCall(bundlerUrl, "eth_getUserOperationReceipt", [userOpHash]);
  }

  async function getGasPriceWei(chainId) {
    const cid = Number(chainId);
    const rpcUrl = resolveRpcUrl(cid);
    const hex = await jsonRpcCall(rpcUrl, "eth_gasPrice", []);
    return BigInt(hex).toString(10);
  }

  return {
    jsonRpcCall,
    sendUserOperation,
    getUserOperationReceipt,
    getGasPriceWei,
  };
}
