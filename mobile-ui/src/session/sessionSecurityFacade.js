import { createAppLockController } from "./appLockController.js";
import { createDeviceRegistryController } from "./deviceRegistryController.js";
import { createQrBiometricPairingController } from "./qrBiometricPairing.js";

export function createSessionSecurityFacade({
  localDeviceId = "android-primary",
  nowFn = () => Date.now(),
  lockStorage = null,
  deviceStorage = null,
  verifyBiometric = null,
  maxAttempts = 5,
  lockoutDurationMs = 30_000,
  usedTokens = new Set(),
} = {}) {
  const appLock = createAppLockController({
    nowFn,
    maxAttempts,
    lockoutDurationMs,
    storage: lockStorage,
    verifyBiometric,
  });

  const deviceRegistry = createDeviceRegistryController({
    localDeviceId,
    nowFn,
    storage: deviceStorage,
  });

  const qrPairing = createQrBiometricPairingController({
    deviceRegistry,
    appLockController: appLock,
    verifyBiometric,
    nowFn,
    usedTokens,
  });

  function hydrateAll() {
    const lockState = appLock.hydrate();
    const devices = deviceRegistry.hydrate();
    return { lockState, devices };
  }

  function getSecurityViewState() {
    const lockState = appLock.getState();
    const devices = deviceRegistry.listDevices();
    return {
      lock: lockState,
      isAppLocked: Boolean(lockState.enabled && lockState.locked),
      devices,
      authorizedDesktopPlugins: devices.filter(
        (d) => d.role === "DESKTOP_PLUGIN" && d.status === "ACTIVE",
      ),
    };
  }

  return {
    appLock,
    deviceRegistry,
    qrPairing,
    hydrateAll,
    getSecurityViewState,
  };
}
