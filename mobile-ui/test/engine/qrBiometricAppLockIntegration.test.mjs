import test from "node:test";
import assert from "node:assert/strict";
import { createAppLockController } from "../../src/session/appLockController.js";
import { createDeviceRegistryController } from "../../src/session/deviceRegistryController.js";
import { createQrBiometricPairingController } from "../../src/session/qrBiometricPairing.js";

test("6-digit PIN defaults biometricEnabled=true, gates QR desktop pairing as step 2, and rejects non-plugin QR types", async () => {
  let nowMs = 5_000;
  let bioAllowed = false;

  const appLock = createAppLockController({
    nowFn: () => nowMs,
    verifyBiometric: async () => bioAllowed,
  });

  const pinRes = appLock.setPin("739204");
  assert.equal(pinRes.ok, true);
  assert.equal(pinRes.state.biometricEnabled, true);

  appLock.lock();
  assert.equal(appLock.getState().locked, true);

  const registry = createDeviceRegistryController({
    localDeviceId: "android-primary",
    nowFn: () => nowMs,
  });

  const pairing = createQrBiometricPairingController({
    deviceRegistry: registry,
    appLockController: appLock,
    nowFn: () => nowMs,
  });

  const qr = JSON.stringify({
    type: "EVM_AUTO_DESK_PAIR_V1",
    desktopDeviceId: "desktop-browser-plugin",
    label: "Desktop Extension",
    pairingToken: "tok-step2-01",
    expiresAtMs: 30_000,
  });

  // Step 1 scanned, Step 2 biometric denied -> pairing blocked and app stays locked
  const denied = await pairing.completePairingFromQr(qr);
  assert.equal(denied.ok, false);
  assert.equal(denied.error, "BIOMETRIC_VERIFICATION_FAILED");
  assert.equal(registry.isDeviceAuthorized("desktop-browser-plugin"), false);
  assert.equal(appLock.getState().locked, true);

  // Step 2 biometric succeeds -> app unlocks and desktop plugin becomes authorized
  bioAllowed = true;
  const approved = await pairing.completePairingFromQr(qr);
  assert.equal(approved.ok, true);
  assert.equal(approved.scope, "DESKTOP_PLUGIN_ONLY");
  assert.equal(registry.isDeviceAuthorized("desktop-browser-plugin"), true);
  assert.equal(appLock.getState().locked, false);

  // Non-plugin QR payload is rejected strictly
  const nonPluginQr = JSON.stringify({
    type: "WALLET_SESSION_OR_GENERIC",
    desktopDeviceId: "other-peer",
    pairingToken: "tok-non-plugin",
    expiresAtMs: 30_000,
  });
  const rejected = await pairing.completePairingFromQr(nonPluginQr);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, "QR_RESERVED_FOR_DESKTOP_PLUGIN");
});
