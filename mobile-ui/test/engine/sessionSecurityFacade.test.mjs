import test from "node:test";
import assert from "node:assert/strict";
import { createSessionSecurityFacade } from "../../src/session/sessionSecurityFacade.js";

test("sessionSecurityFacade hydrates lock and devices, unlocks with 6-digit PIN, and pairs desktop plugin via QR + biometric", async () => {
  let nowMs = 20_000;
  let bioOk = true;

  const lockStore = new Map();
  const deviceStore = new Map();
  const makeStorage = (map) => ({
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
  });

  const facade = createSessionSecurityFacade({
    localDeviceId: "android-primary",
    nowFn: () => nowMs,
    lockStorage: makeStorage(lockStore),
    deviceStorage: makeStorage(deviceStore),
    verifyBiometric: async () => bioOk,
  });

  facade.hydrateAll();
  assert.equal(facade.appLock.setPin("654321").ok, true);
  assert.equal(facade.appLock.getState().biometricEnabled, true);

  facade.appLock.lock();
  assert.equal(facade.getSecurityViewState().isAppLocked, true);

  assert.equal(facade.appLock.unlockWithPin("654321").ok, true);
  assert.equal(facade.getSecurityViewState().isAppLocked, false);

  const qr = JSON.stringify({
    type: "EVM_AUTO_DESK_PAIR_V1",
    desktopDeviceId: "desktop-plugin-alpha",
    label: "Desktop Companion",
    pairingToken: "tok-facade-1",
    expiresAtMs: 50_000,
  });

  const pairRes = await facade.qrPairing.completePairingFromQr(qr);
  assert.equal(pairRes.ok, true);
  assert.equal(pairRes.scope, "DESKTOP_PLUGIN_ONLY");
  assert.equal(facade.getSecurityViewState().authorizedDesktopPlugins.length, 1);

  assert.equal(facade.deviceRegistry.revokeDevice("desktop-plugin-alpha").ok, true);
  assert.equal(facade.getSecurityViewState().authorizedDesktopPlugins.length, 0);
});
