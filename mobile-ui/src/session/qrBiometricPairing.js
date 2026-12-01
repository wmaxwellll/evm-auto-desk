export function parsePairingQrPayload(rawPayload) {
  let data = rawPayload;
  if (typeof rawPayload === "string") {
    try {
      data = JSON.parse(rawPayload);
    } catch {
      return { ok: false, error: "INVALID_QR_JSON" };
    }
  }
  if (!data || typeof data !== "object") {
    return { ok: false, error: "INVALID_QR_PAYLOAD" };
  }
  if (data.type !== "EVM_AUTO_DESK_PAIR_V1") {
    return { ok: false, error: "QR_RESERVED_FOR_DESKTOP_PLUGIN" };
  }
  const desktopDeviceId = String(data.desktopDeviceId || "").trim();
  const pairingToken = String(data.pairingToken || "").trim();
  const expiresAtMs = Number(data.expiresAtMs || 0);

  if (!desktopDeviceId || !pairingToken || !expiresAtMs) {
    return { ok: false, error: "MISSING_QR_FIELDS" };
  }

  return {
    ok: true,
    payload: {
      type: data.type,
      role: "DESKTOP_PLUGIN",
      desktopDeviceId,
      label: String(data.label || "Desktop Plugin").trim() || "Desktop Plugin",
      pairingToken,
      expiresAtMs,
    },
  };
}

export function createQrBiometricPairingController({
  deviceRegistry,
  appLockController = null,
  verifyBiometric = null,
  nowFn = () => Date.now(),
  usedTokens = new Set(),
} = {}) {
  if (!deviceRegistry || typeof deviceRegistry.addDevice !== "function") {
    throw new Error("deviceRegistry with addDevice is required");
  }

  async function runSecondStepBiometric(context) {
    if (appLockController && typeof appLockController.unlockWithBiometric === "function") {
      const lockState = typeof appLockController.getState === "function" ? appLockController.getState() : null;
      if (!lockState || lockState.biometricEnabled !== false) {
        const res = await appLockController.unlockWithBiometric();
        return Boolean(res && res.ok);
      }
    }
    if (typeof verifyBiometric === "function") {
      return Boolean(await verifyBiometric(context));
    }
    return false;
  }

  async function completePairingFromQr(rawQrPayload) {
    const parsed = parsePairingQrPayload(rawQrPayload);
    if (!parsed.ok) {
      return parsed;
    }

    const { desktopDeviceId, label, pairingToken, expiresAtMs } = parsed.payload;
    const nowMs = Number(nowFn());

    if (nowMs > expiresAtMs) {
      return { ok: false, error: "QR_PAIRING_EXPIRED" };
    }
    if (usedTokens.has(pairingToken)) {
      return { ok: false, error: "QR_PAIRING_TOKEN_ALREADY_USED" };
    }

    // Step 2: Biometric authentication required after scanning desktop plugin QR
    const biometricOk = await runSecondStepBiometric({
      reason: `Authorize desktop plugin (${label})`,
      desktopDeviceId,
      scope: "DESKTOP_PLUGIN_ONLY",
    });
    if (!biometricOk) {
      return { ok: false, error: "BIOMETRIC_VERIFICATION_FAILED" };
    }

    usedTokens.add(pairingToken);
    const added = deviceRegistry.addDevice({
      deviceId: desktopDeviceId,
      label,
      role: "DESKTOP_PLUGIN",
    });

    if (!added.ok) {
      return added;
    }

    return {
      ok: true,
      scope: "DESKTOP_PLUGIN_ONLY",
      device: added.device,
      pairedAtMs: nowMs,
    };
  }

  return {
    completePairingFromQr,
  };
}
