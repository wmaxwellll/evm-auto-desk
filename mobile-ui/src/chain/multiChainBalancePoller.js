const BALANCE_OF_SELECTOR = "0x70a08231";

function padAddress(address) {
  const clean = String(address || "").trim().toLowerCase().replace(/^0x/, "");
  return clean.padStart(64, "0");
}

function parseHexQuantity(hexStr) {
  if (typeof hexStr !== "string" || !/^0x[0-9a-fA-F]+$/.test(hexStr)) {
    throw new Error(`Invalid hex quantity: ${String(hexStr)}`);
  }
  return BigInt(hexStr).toString();
}

export async function defaultJsonRpcCall(rpcUrl, method, params = [], { timeoutMs = 4000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status}`);
    }
    const json = await res.json();
    if (json.error) {
      throw new Error(json.error.message || "RPC error");
    }
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

export function classifyHeartbeatStatus({
  lastSuccessAtMs = null,
  nowMs = Date.now(),
  staleAfterMs = 15_000,
  offlineAfterMs = 45_000,
} = {}) {
  if (lastSuccessAtMs === null || lastSuccessAtMs === undefined) {
    return "OFFLINE";
  }
  const ageMs = Math.max(0, Number(nowMs) - Number(lastSuccessAtMs));
  if (ageMs >= Number(offlineAfterMs)) {
    return "OFFLINE";
  }
  if (ageMs >= Number(staleAfterMs)) {
    return "STALE";
  }
  return "LIVE";
}

export function createMultiChainBalancePoller({
  chains = [],
  callRpc = defaultJsonRpcCall,
  timeoutMs = 3_500,
  staleAfterMs = 15_000,
  offlineAfterMs = 45_000,
} = {}) {
  const chainConfigs = Array.isArray(chains) ? chains : [];
  const lastGoodByChain = new Map();

  async function queryWithFailover(rpcUrls, method, params, nowMs) {
    const urls = Array.isArray(rpcUrls) ? rpcUrls : [];
    const errors = [];
    for (const url of urls) {
      try {
        const result = await callRpc(url, method, params, { timeoutMs, nowMs });
        return { ok: true, rpcUrl: url, result };
      } catch (err) {
        errors.push({ rpcUrl: url, error: err?.message || String(err) });
      }
    }
    return { ok: false, rpcUrl: null, errors };
  }

  async function pollChain(chainCfg, nowMs = Date.now()) {
    const chainId = Number(chainCfg.chainId);
    const name = chainCfg.name || `CHAIN_${chainId}`;
    const account = chainCfg.account;
    const rpcUrls = Array.isArray(chainCfg.rpcUrls) ? chainCfg.rpcUrls : [];
    const tokens = Array.isArray(chainCfg.tokens) ? chainCfg.tokens : [];

    const prev = lastGoodByChain.get(chainId) || {
      nativeBalanceRaw: "0",
      tokens: {},
      lastSuccessAtMs: null,
      activeRpcUrl: null,
    };

    const nativeRes = await queryWithFailover(
      rpcUrls,
      "eth_getBalance",
      [account, "latest"],
      nowMs,
    );

    let allSucceeded = nativeRes.ok;
    let activeRpcUrl = nativeRes.ok ? nativeRes.rpcUrl : prev.activeRpcUrl;
    let nativeBalanceRaw = prev.nativeBalanceRaw;
    const errors = [...(nativeRes.errors || [])];

    if (nativeRes.ok) {
      nativeBalanceRaw = parseHexQuantity(nativeRes.result);
    }

    const nextTokens = { ...prev.tokens };
    for (const tok of tokens) {
      const symbol = tok.symbol || tok.address;
      const data = `${BALANCE_OF_SELECTOR}${padAddress(account)}`;
      const tokRes = await queryWithFailover(
        rpcUrls,
        "eth_call",
        [{ to: tok.address, data }, "latest"],
        nowMs,
      );
      if (tokRes.ok) {
        nextTokens[symbol] = parseHexQuantity(tokRes.result);
        if (!activeRpcUrl) activeRpcUrl = tokRes.rpcUrl;
      } else {
        allSucceeded = false;
        errors.push(...(tokRes.errors || []));
      }
    }

    const lastSuccessAtMs = allSucceeded ? Number(nowMs) : prev.lastSuccessAtMs;
    const updatedRecord = {
      nativeBalanceRaw,
      tokens: nextTokens,
      lastSuccessAtMs,
      activeRpcUrl,
    };

    if (allSucceeded) {
      lastGoodByChain.set(chainId, updatedRecord);
    }

    const status = classifyHeartbeatStatus({
      lastSuccessAtMs,
      nowMs,
      staleAfterMs,
      offlineAfterMs,
    });

    return {
      chainId,
      name,
      account,
      status,
      activeRpcUrl,
      nativeBalanceRaw,
      tokens: nextTokens,
      lastSuccessAtMs,
      ageMs: lastSuccessAtMs !== null ? Math.max(0, Number(nowMs) - lastSuccessAtMs) : null,
      errors,
    };
  }

  async function pollAll(nowMs = Date.now()) {
    const ts = Number(nowMs);
    const chainResults = [];
    for (const cfg of chainConfigs) {
      chainResults.push(await pollChain(cfg, ts));
    }

    const statuses = chainResults.map((c) => c.status);
    let overallStatus = "OFFLINE";
    if (statuses.length > 0 && statuses.every((s) => s === "LIVE")) {
      overallStatus = "LIVE";
    } else if (statuses.some((s) => s === "LIVE" || s === "STALE")) {
      overallStatus = "STALE";
    }

    return {
      polledAtMs: ts,
      bridgeStatus: overallStatus,
      chains: chainResults,
    };
  }

  return {
    pollChain,
    pollAll,
  };
}
