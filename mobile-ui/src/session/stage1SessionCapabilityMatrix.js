import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientModulePath = path.join(__dirname, "multiWalletSessionClient.js");

function createFallbackSessionAdapter({ reownTransport, nowFn }) {
  const sessions = new Map();
  let counter = 0;

  return {
    getSession(sessionId) {
      return sessions.get(sessionId) || null;
    },
    async connectWalletSession({ walletLabel, chains, sessionMetadata = {} }) {
      counter += 1;
      const connected = reownTransport && typeof reownTransport.connect === "function"
        ? await reownTransport.connect({ walletLabel, chains, sessionMetadata })
        : {
            topic: `wc-local-${counter}`,
            accounts: [`0x000000000000000000000000000000000000000${counter}`],
            chainIds: chains,
          };

      const sessionId = `session-${counter}`;
      const record = {
        sessionId,
        walletLabel,
        status: "active",
        accounts: connected.accounts || [],
        chainIds: connected.chainIds || chains,
        sessionMetadata,
        createdAtMs: nowFn(),
      };
      sessions.set(sessionId, record);
      return record;
    },
    async sendScopedTransaction({ sessionId, tx, nowMs = nowFn(), customSender }) {
      const record = sessions.get(sessionId);
      if (!record || record.status !== "active") {
        throw new Error(`Session ${sessionId} is missing or inactive`);
      }
      if (typeof customSender === "function") {
        return customSender({ sessionId, session: record, tx, nowMs });
      }
      if (reownTransport && typeof reownTransport.sendTransaction === "function") {
        return reownTransport.sendTransaction({ sessionId, session: record, tx, nowMs });
      }
      return { txHash: "0x" + "00".repeat(32) };
    },
  };
}

let createReownWalletConnectAdapter = createFallbackSessionAdapter;
if (fs.existsSync(clientModulePath)) {
  const loaded = await import("./multiWalletSessionClient.js");
  if (typeof loaded.createReownWalletConnectAdapter === "function") {
    createReownWalletConnectAdapter = loaded.createReownWalletConnectAdapter;
  }
}

export const SUPPORTED_AUTOMATION_CHAINS = Object.freeze({
  1: { chainId: 1, name: "Ethereum Mainnet", supportsEip7702: true, supportsErc7579: true },
  10: { chainId: 10, name: "Optimism", supportsEip7702: true, supportsErc7579: true },
  137: { chainId: 137, name: "Polygon", supportsEip7702: true, supportsErc7579: true },
  8453: { chainId: 8453, name: "Base", supportsEip7702: true, supportsErc7579: true },
  42161: { chainId: 42161, name: "Arbitrum One", supportsEip7702: true, supportsErc7579: true },
});

const WALLET_CAPABILITY_PROFILES = Object.freeze({
  metamask: { walletKey: "metamask", label: "MetaMask", eip7702: true, erc7579: true, unattendedSessionKeys: true },
  rabby: { walletKey: "rabby", label: "Rabby", eip7702: true, erc7579: true, unattendedSessionKeys: true },
  rainbow: { walletKey: "rainbow", label: "Rainbow", eip7702: true, erc7579: false, unattendedSessionKeys: true },
  trust: { walletKey: "trust", label: "Trust Wallet", eip7702: false, erc7579: false, unattendedSessionKeys: false },
  safe: { walletKey: "safe", label: "Safe", eip7702: false, erc7579: true, unattendedSessionKeys: true },
});

function normalizeWalletKey(walletLabel = "") {
  const raw = String(walletLabel || "").trim().toLowerCase();
  if (raw.includes("metamask")) return "metamask";
  if (raw.includes("rabby")) return "rabby";
  if (raw.includes("rainbow")) return "rainbow";
  if (raw.includes("trust")) return "trust";
  if (raw.includes("safe")) return "safe";
  return "generic-evm";
}

function extractSessionAccounts(session, sessionMetadata = {}) {
  const candidates = [];
  if (Array.isArray(session?.accounts)) candidates.push(...session.accounts);
  if (typeof session?.account === "string") candidates.push(session.account);
  if (typeof session?.address === "string") candidates.push(session.address);
  if (Array.isArray(sessionMetadata?.accounts)) candidates.push(...sessionMetadata.accounts);
  if (typeof sessionMetadata?.account === "string") candidates.push(sessionMetadata.account);
  if (typeof sessionMetadata?.walletAddress === "string") candidates.push(sessionMetadata.walletAddress);

  return candidates
    .map((entry) => {
      if (typeof entry !== "string") return "";
      const parts = entry.trim().split(":");
      return parts[parts.length - 1].trim();
    })
    .filter(Boolean);
}

export function evaluateWalletSessionCapability({
  walletLabel = "",
  chainId = 8453,
  declaredCapabilities = {},
} = {}) {
  const chainInfo = SUPPORTED_AUTOMATION_CHAINS[Number(chainId)] || null;
  if (!chainInfo) {
    return {
      supported: false,
      mode: "UNSUPPORTED_CHAIN",
      unattendedEligible: false,
      reason: `Chain ${chainId} is not enabled for Stage 1 automation`,
    };
  }

  const walletKey = normalizeWalletKey(walletLabel);
  const baseProfile = WALLET_CAPABILITY_PROFILES[walletKey] || {
    walletKey,
    label: walletLabel || "External EVM Wallet",
    eip7702: false,
    erc7579: false,
    unattendedSessionKeys: false,
  };

  const eip7702 = Boolean(declaredCapabilities.eip7702 ?? baseProfile.eip7702) && chainInfo.supportsEip7702;
  const erc7579 = Boolean(declaredCapabilities.erc7579 ?? baseProfile.erc7579) && chainInfo.supportsErc7579;

  if (erc7579) {
    return {
      supported: true,
      walletKey,
      chainId: chainInfo.chainId,
      chainName: chainInfo.name,
      mode: "ERC7579_SMART_ACCOUNT",
      unattendedEligible: true,
      requiresInteractivePrompt: false,
      reason: "Supports ERC-7579 scoped session module execution via bundler",
    };
  }

  if (eip7702) {
    return {
      supported: true,
      walletKey,
      chainId: chainInfo.chainId,
      chainName: chainInfo.name,
      mode: "EIP7702_SESSION",
      unattendedEligible: true,
      requiresInteractivePrompt: false,
      reason: "Supports EIP-7702 delegated session key execution",
    };
  }

  return {
    supported: true,
    walletKey,
    chainId: chainInfo.chainId,
    chainName: chainInfo.name,
    mode: "MANUAL_WALLETCONNECT_FALLBACK",
    unattendedEligible: false,
    requiresInteractivePrompt: true,
    reason: "Wallet lacks unattended session-key support; requires interactive WalletConnect approval",
  };
}

export function createStage1ReownBundlerBridge({
  reownTransport,
  bundlerTransport = null,
  nowFn = () => Date.now(),
} = {}) {
  const adapter = createReownWalletConnectAdapter({
    transport: reownTransport,
    nowFn,
  });

  const capabilityBySession = new Map();

  async function pairSessionWithCapabilities({
    walletLabel,
    chainId = 8453,
    declaredCapabilities = {},
    sessionMetadata = {},
  }) {
    const capability = evaluateWalletSessionCapability({
      walletLabel,
      chainId,
      declaredCapabilities,
    });

    if (!capability.supported) {
      throw new Error(capability.reason);
    }

    const session = await adapter.connectWalletSession({
      walletLabel,
      chains: [Number(chainId)],
      sessionMetadata: {
        ...sessionMetadata,
        executionMode: capability.mode,
        unattendedEligible: capability.unattendedEligible,
      },
    });

    const accounts = extractSessionAccounts(session, sessionMetadata);
    capabilityBySession.set(session.sessionId, {
      ...capability,
      accounts,
    });

    return { session, capability: capabilityBySession.get(session.sessionId) };
  }

  async function dispatchAutomatedAction({
    sessionId,
    tx,
    nowMs = nowFn(),
    allowInteractiveFallback = false,
  }) {
    const capability = capabilityBySession.get(sessionId);
    if (!capability) {
      throw new Error(`No capability record found for session ${sessionId}`);
    }

    if (!capability.unattendedEligible && !allowInteractiveFallback) {
      throw new Error(
        `Session ${sessionId} (${capability.mode}) requires interactive WalletConnect approval`
      );
    }

    if (
      (capability.mode === "ERC7579_SMART_ACCOUNT" || capability.mode === "EIP7702_SESSION") &&
      bundlerTransport &&
      typeof bundlerTransport.sendUserOperation === "function"
    ) {
      return adapter.sendScopedTransaction({
        sessionId,
        tx,
        nowMs,
        customSender: async (scopedPayload) =>
          bundlerTransport.sendUserOperation({
            sessionId,
            mode: capability.mode,
            chainId: capability.chainId,
            tx: scopedPayload.tx,
          }),
      });
    }

    return adapter.sendScopedTransaction({
      sessionId,
      tx,
      nowMs,
    });
  }

  return {
    adapter,
    pairSessionWithCapabilities,
    dispatchAutomatedAction,
    getSessionCapability: (sessionId) => capabilityBySession.get(sessionId) || null,
  };
}
