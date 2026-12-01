export const DEFAULT_TESTNET_CHAIN_ID = 84532; // Base Sepolia
export const DEFAULT_TESTNET_RPC_URL = "https://sepolia.base.org";

export function toHexChainId(chainId) {
  return `0x${Number(chainId || DEFAULT_TESTNET_CHAIN_ID).toString(16)}`;
}

export function createTestnetEip1193Provider({
  rpcUrl = DEFAULT_TESTNET_RPC_URL,
  chainId = DEFAULT_TESTNET_CHAIN_ID,
  account = null,
  externalProvider = null,
} = {}) {
  async function jsonRpc(method, params = []) {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method,
        params,
      }),
    });

    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status} on ${method}`);
    }

    const json = await res.json();
    if (json.error) {
      throw new Error(json.error.message || `RPC error on ${method}`);
    }
    return json.result;
  }

  return {
    isTestnetHelper: true,
    rpcUrl,
    chainId,
    async request({ method, params = [] }) {
      if (method === "eth_chainId") {
        return toHexChainId(chainId);
      }

      if (method === "eth_accounts" || method === "eth_requestAccounts") {
        if (externalProvider && typeof externalProvider.request === "function") {
          const accts = await externalProvider.request({ method, params });
          if (Array.isArray(accts) && accts.length > 0) return accts;
        }
        return account ? [account] : [];
      }

      if (method === "wallet_switchEthereumChain") {
        const targetHex = params?.[0]?.chainId;
        if (targetHex && targetHex.toLowerCase() !== toHexChainId(chainId).toLowerCase()) {
          throw new Error(`Expected chain ${toHexChainId(chainId)}, got ${targetHex}`);
        }
        return null;
      }

      if (method === "wallet_requestExecutionPermissions") {
        if (externalProvider && typeof externalProvider.request === "function") {
          return externalProvider.request({ method, params });
        }
        return {
          permissionId: `testnet-perm-${Date.now()}`,
          grantedVia: "testnet-rpc-harness",
          chainId,
        };
      }

      if (method === "wallet_sendCalls") {
        if (externalProvider && typeof externalProvider.request === "function") {
          return externalProvider.request({ method, params });
        }
        return jsonRpc(method, params);
      }

      return jsonRpc(method, params);
    },
  };
}
