import crypto from "node:crypto";

function hashPin(pin, salt) {
  return crypto.createHash("sha256").update(`${salt}:${pin}`).digest("hex");
}

function isValidSixDigitPin(pin) {
  return typeof pin === "string" && /^\d{6}$/.test(pin);
}

export function createAppLockController({
  nowFn = () => Date.now(),
  maxAttempts = 5,
  lockoutDurationMs = 30_000,
  storage = null,
  storageKey = "evm_auto_desk_app_lock_v1",
  verifyBiometric = null,
} = {}) {
  const initialSalt = crypto.randomBytes(8).toString("hex");
  let state = {
    enabled: false,
    locked: false,
    biometricEnabled: true,
    pinHash: null,
    salt: initialSalt,
    failedAttempts: 0,
    lockoutUntilMs: null,
  };

  function persist() {
    if (!storage || typeof storage.setItem !== "function") return;
    storage.setItem(
      storageKey,
      JSON.stringify({
        enabled: state.enabled,
        locked: state.locked,
        biometricEnabled: state.biometricEnabled,
        pinHash: state.pinHash,
        salt: state.salt,
        failedAttempts: state.failedAttempts,
        lockoutUntilMs: state.lockoutUntilMs,
      }),
    );
  }

  function hydrate() {
    if (!storage || typeof storage.getItem !== "function") return getState();
    const raw = storage.getItem(storageKey);
    if (!raw) return getState();
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        state = {
          enabled: Boolean(parsed.enabled),
          locked: parsed.enabled ? Boolean(parsed.locked ?? true) : false,
          biometricEnabled: parsed.biometricEnabled !== undefined ? Boolean(parsed.biometricEnabled) : true,
          pinHash: typeof parsed.pinHash === "string" ? parsed.pinHash : null,
          salt: typeof parsed.salt === "string" && parsed.salt ? parsed.salt : state.salt,
          failedAttempts: Number(parsed.failedAttempts || 0),
          lockoutUntilMs: parsed.lockoutUntilMs ? Number(parsed.lockoutUntilMs) : null,
        };
      }
    } catch {
      // Ignore malformed persisted lock payload
    }
    return getState();
  }

  function getState() {
    const now = Number(nowFn());
    const activeLockout = state.lockoutUntilMs && now < state.lockoutUntilMs ? state.lockoutUntilMs : null;
    return {
      enabled: state.enabled,
      locked: state.enabled ? state.locked : false,
      pinConfigured: Boolean(state.pinHash),
      biometricEnabled: state.biometricEnabled,
      failedAttempts: state.failedAttempts,
      lockoutUntilMs: activeLockout,
    };
  }

  function setPin(pin, { enableBiometric = true } = {}) {
    if (!isValidSixDigitPin(pin)) {
      return { ok: false, error: "PIN_MUST_BE_6_DIGITS" };
    }
    state.salt = state.salt || crypto.randomBytes(8).toString("hex");
    state.pinHash = hashPin(pin, state.salt);
    state.enabled = true;
    state.locked = false;
    state.biometricEnabled = Boolean(enableBiometric);
    state.failedAttempts = 0;
    state.lockoutUntilMs = null;
    persist();
    return { ok: true, state: getState() };
  }

  function setBiometricEnabled(enabled) {
    if (!state.pinHash && enabled) {
      return { ok: false, error: "PIN_NOT_CONFIGURED" };
    }
    state.biometricEnabled = Boolean(enabled);
    persist();
    return { ok: true, state: getState() };
  }

  function lock() {
    if (!state.enabled || !state.pinHash) {
      return { ok: true, state: getState() };
    }
    state.locked = true;
    persist();
    return { ok: true, state: getState() };
  }

  function unlockWithPin(pin) {
    const now = Number(nowFn());
    if (state.lockoutUntilMs && now < state.lockoutUntilMs) {
      return { ok: false, error: "LOCKED_OUT", lockoutUntilMs: state.lockoutUntilMs, state: getState() };
    }
    if (!state.enabled || !state.pinHash) {
      state.locked = false;
      persist();
      return { ok: true, state: getState() };
    }
    if (!isValidSixDigitPin(pin)) {
      return { ok: false, error: "INVALID_PIN_FORMAT", state: getState() };
    }
    const candidateHash = hashPin(pin, state.salt);
    if (candidateHash === state.pinHash) {
      state.locked = false;
      state.failedAttempts = 0;
      state.lockoutUntilMs = null;
      persist();
      return { ok: true, state: getState() };
    }

    state.failedAttempts += 1;
    if (state.failedAttempts >= maxAttempts) {
      state.lockoutUntilMs = now + lockoutDurationMs;
      state.failedAttempts = 0;
    }
    persist();
    return { ok: false, error: "INCORRECT_PIN", state: getState() };
  }

  async function unlockWithBiometric() {
    const now = Number(nowFn());
    if (state.lockoutUntilMs && now < state.lockoutUntilMs) {
      return { ok: false, error: "LOCKED_OUT", lockoutUntilMs: state.lockoutUntilMs, state: getState() };
    }
    if (!state.enabled || !state.pinHash) {
      state.locked = false;
      persist();
      return { ok: true, state: getState() };
    }
    if (!state.biometricEnabled) {
      return { ok: false, error: "BIOMETRIC_DISABLED", state: getState() };
    }
    if (typeof verifyBiometric !== "function") {
      return { ok: false, error: "BIOMETRIC_UNAVAILABLE", state: getState() };
    }
    const verified = await verifyBiometric();
    if (!verified) {
      return { ok: false, error: "BIOMETRIC_FAILED", state: getState() };
    }
    state.locked = false;
    state.failedAttempts = 0;
    state.lockoutUntilMs = null;
    persist();
    return { ok: true, state: getState() };
  }

  async function resetForgotPin(newPin, { requireBiometricIfEnabled = true } = {}) {
    if (!isValidSixDigitPin(newPin)) {
      return { ok: false, error: "PIN_MUST_BE_6_DIGITS" };
    }
    if (requireBiometricIfEnabled && state.biometricEnabled) {
      if (typeof verifyBiometric !== "function") {
        return { ok: false, error: "BIOMETRIC_UNAVAILABLE" };
      }
      const verified = await verifyBiometric();
      if (!verified) {
        return { ok: false, error: "BIOMETRIC_FAILED" };
      }
    }
    state.salt = crypto.randomBytes(8).toString("hex");
    state.pinHash = hashPin(newPin, state.salt);
    state.enabled = true;
    state.locked = false;
    state.failedAttempts = 0;
    state.lockoutUntilMs = null;
    persist();
    return { ok: true, state: getState() };
  }

  function disableLock() {
    state.enabled = false;
    state.locked = false;
    state.biometricEnabled = false;
    state.pinHash = null;
    state.failedAttempts = 0;
    state.lockoutUntilMs = null;
    persist();
    return { ok: true, state: getState() };
  }

  return {
    getState,
    hydrate,
    setPin,
    setBiometricEnabled,
    lock,
    unlockWithPin,
    unlockWithBiometric,
    resetForgotPin,
    disableLock,
  };
}
