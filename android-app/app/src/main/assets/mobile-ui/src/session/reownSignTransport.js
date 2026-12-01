const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function normalizeAccountAddress(entry) {
  if (typeof entry !== "string") return "";
  const parts = entry.trim().split(":");
  const addr = parts[parts.length - 1].trim();
  return HEX_ADDR_RE.test(addr) ? addr : "";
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

export function createReownSignTransport({
  signClient = null,
  requiredMethods = ["eth_sendTransaction", "personal_sign"],
  requiredEvents = ["chainChanged", "accountsChanged"],
  onPairingUri = null,
} = {}) {
  if (!signClient || typeof signClient !== "object") {
    throw new Error("createReownSignTransport requires a signClient instance");
  }

  async function connect({ chains = [8453], sessionMetadata = {} } = {}) {
    if (typeof signClient.connect !== "function") {
      throw new Error("signClient is missing a connect() method");
    }

    const numericChains = Array.from(
      new Set((Array.isArray(chains) ? chains : [8453]).map((c) => Number(c)).filter(Number.isFinite))
    );
    const eip155Chains = numericChains.map((id) => `eip155:${id}`);

    const sessionNamespace = sessionMetadata?.erc7579
      ? {
          eip155: {
            methods: Array.from(new Set([...requiredMethods, "wallet_sendCalls"])),
            chains: eip155Chains,
            events: requiredEvents,
          },
        }
      : {
          eip155: {
            methods: requiredMethods,
            chains: eip155Chains,
            events: requiredEvents,
          },
        };

    const pairing = await signClient.connect({
      requiredNamespaces: sessionNamespace,
      chains: numericChains,
      sessionMetadata,
    });

    if (pairing?.uri && typeof onPairingUri === "function") {
      await onPairingUri(pairing.uri);
    }

    const approved =
      typeof pairing?.approval === "function" ? await pairing.approval() : pairing;

    const rawAccounts = Array.isArray(approved?.accounts)
      ? approved.accounts
      : Object.values(approved?.namespaces || {}).flatMap((ns) => ns?.accounts || []);

    const accounts = rawAccounts.map(normalizeAccountAddress).filter(Boolean);
    const topic = approved?.topic || pairing?.topic || null;

    return {
      topic,
      accounts,
      chainIds: Array.isArray(approved?.chainIds) && approved.chainIds.length > 0
        ? approved.chainIds
        : numericChains,
    };
  }

  async function sendTransaction(payload = {}) {
    if (typeof signClient.request !== "function") {
      throw new Error("signClient is missing a request() method");
    }

    const session = payload.session || {};
    const tx = payload.tx || {};
    const topic = session.topic || payload.topic;

    if (!topic) {
      throw new Error("Active WalletConnect session topic is required to send a transaction");
    }

    const chainId = Number(
      payload.chainId ||
        session.chainIds?.[0] ||
        8453
    );

    const from =
      normalizeAccountAddress(tx.from) ||
      normalizeAccountAddress(session.accounts?.[0]) ||
      undefined;

    if (!tx.to || !HEX_ADDR_RE.test(String(tx.to).trim())) {
      throw new Error("Transaction target (tx.to) must be a valid 20-byte EVM address");
    }

    const txParams = {
      ...(from ? { from } : {}),
      to: String(tx.to).trim(),
      data: typeof tx.data === "string" && tx.data.trim().length > 0 ? tx.data.trim() : "0x",
      value: normalizeHexValue(tx.valueWei ?? tx.value ?? "0"),
    };

    const result = await signClient.request({
      topic,
      chainId: `eip155:${chainId}`,
      request: {
        method: "eth_sendTransaction",
        params: [txParams],
      },
    });

    if (typeof result === "string") {
      return { txHash: result };
    }
    if (result && typeof result === "object") {
      return {
        ...result,
        txHash: result.txHash || result.hash || null,
      };
    }
    return { txHash: null };
  }

  async function disconnect({ topic, reason = "User disconnected session" } = {}) {
    if (!topic || typeof signClient.disconnect !== "function") {
      return;
    }
    await signClient.disconnect({
      topic,
      reason: { code: 6000, message: reason },
    });
  }

  return {
    connect,
    sendTransaction,
    disconnect,
  };
}
