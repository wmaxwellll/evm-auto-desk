export const PERSISTENCE_STORAGE_KEY = "@cntrl/automation_state_v1";

const memoryFallbackStore = new Map();

function getDefaultStorage() {
  if (typeof globalThis !== "undefined" && globalThis.__CNTRL_STORAGE__) {
    return globalThis.__CNTRL_STORAGE__;
  }
  return {
    async getItem(key) {
      return memoryFallbackStore.has(key) ? memoryFallbackStore.get(key) : null;
    },
    async setItem(key, value) {
      memoryFallbackStore.set(key, String(value));
    },
    async removeItem(key) {
      memoryFallbackStore.delete(key);
    },
  };
}

export async function loadPersistedState(storage = getDefaultStorage()) {
  try {
    const raw = await storage.getItem(PERSISTENCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;

    return {
      selectedRuleType:
        typeof parsed.selectedRuleType === "string" ? parsed.selectedRuleType : null,
      selectedTtlKey:
        typeof parsed.selectedTtlKey === "string" ? parsed.selectedTtlKey : null,
      walletAddress:
        typeof parsed.walletAddress === "string" ? parsed.walletAddress : null,
      sessionState:
        parsed.sessionState && typeof parsed.sessionState === "object"
          ? parsed.sessionState
          : null,
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : null,
    };
  } catch {
    return null;
  }
}

export async function savePersistedState(
  { selectedRuleType, selectedTtlKey, walletAddress, sessionState },
  storage = getDefaultStorage()
) {
  // Strip raw provider or sensitive fields; store only non-secret rule & session metadata.
  const sanitizedSession = sessionState
    ? {
        mode: sessionState.mode ?? null,
        account: sessionState.account ?? null,
        chainId: sessionState.chainId ?? null,
        sessionKeyAddress: sessionState.sessionKeyAddress ?? null,
        expiresAt: sessionState.expiresAt ?? null,
        spendLimitWei: sessionState.spendLimitWei ?? null,
        maxGasGwei: sessionState.maxGasGwei ?? null,
        allowedTargets: Array.isArray(sessionState.allowedTargets)
          ? sessionState.allowedTargets
          : [],
        ruleId: sessionState.ruleId ?? null,
        status: sessionState.status ?? null,
        grantedAt: sessionState.grantedAt ?? null,
        permissionId: sessionState.permissionId ?? null,
      }
    : null;

  const payload = {
    selectedRuleType: selectedRuleType ?? "PRICE_DROP_PCT",
    selectedTtlKey: selectedTtlKey ?? "24h",
    walletAddress: walletAddress ?? null,
    sessionState: sanitizedSession,
    savedAt: new Date().toISOString(),
  };

  await storage.setItem(PERSISTENCE_STORAGE_KEY, JSON.stringify(payload));
  return payload;
}

export async function clearPersistedState(storage = getDefaultStorage()) {
  if (storage && typeof storage.removeItem === "function") {
    await storage.removeItem(PERSISTENCE_STORAGE_KEY);
    return true;
  }
  memoryFallbackStore.delete(PERSISTENCE_STORAGE_KEY);
  return true;
}

const memoryWalletRegistry = new Map();

function registryKey(account, chainId) {
  return `${String(account || "").toLowerCase()}:${Number(chainId || 84532)}`;
}

export function saveWalletSession(account, chainId, sessionRecord) {
  if (!account) return null;
  const key = registryKey(account, chainId);
  const entry = {
    account: String(account).toLowerCase(),
    chainId: Number(chainId || 84532),
    updatedAtMs: Date.now(),
    ...sessionRecord,
  };
  memoryWalletRegistry.set(key, entry);
  return entry;
}

export function getWalletSession(account, chainId) {
  if (!account) return null;
  return memoryWalletRegistry.get(registryKey(account, chainId)) || null;
}

export function listWalletSessions() {
  return Array.from(memoryWalletRegistry.values());
}

export function removeWalletSession(account, chainId) {
  if (!account) return false;
  return memoryWalletRegistry.delete(registryKey(account, chainId));
}
