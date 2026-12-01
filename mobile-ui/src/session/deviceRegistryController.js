export const DEVICE_STATUS = Object.freeze({
  ACTIVE: "ACTIVE",
  REVOKED: "REVOKED",
});

export function createDeviceRegistryController({
  localDeviceId = "android-primary",
  nowFn = () => Date.now(),
  storage = null,
  storageKey = "evm_auto_desk_paired_devices_v1",
} = {}) {
  const devices = new Map();

  function ensureLocalDevice() {
    if (!devices.has(localDeviceId)) {
      const nowMs = Number(nowFn());
      devices.set(localDeviceId, {
        deviceId: localDeviceId,
        label: "Primary Device",
        role: "PRIMARY",
        status: DEVICE_STATUS.ACTIVE,
        pairedAtMs: nowMs,
        lastSeenAtMs: nowMs,
      });
    }
  }

  ensureLocalDevice();

  function persist() {
    if (!storage || typeof storage.setItem !== "function") return;
    storage.setItem(
      storageKey,
      JSON.stringify({
        localDeviceId,
        devices: Array.from(devices.values()),
      }),
    );
  }

  function hydrate() {
    if (!storage || typeof storage.getItem !== "function") {
      ensureLocalDevice();
      return listDevices();
    }
    const raw = storage.getItem(storageKey);
    if (!raw) {
      ensureLocalDevice();
      return listDevices();
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.devices)) {
        devices.clear();
        for (const d of parsed.devices) {
          if (d && d.deviceId) {
            devices.set(String(d.deviceId), {
              deviceId: String(d.deviceId),
              label: String(d.label || d.deviceId),
              role: String(d.role || "PEER"),
              status: d.status === DEVICE_STATUS.REVOKED ? DEVICE_STATUS.REVOKED : DEVICE_STATUS.ACTIVE,
              pairedAtMs: Number(d.pairedAtMs || 0),
              lastSeenAtMs: Number(d.lastSeenAtMs || d.pairedAtMs || 0),
            });
          }
        }
      }
    } catch {
      // Ignore malformed persisted device registry
    }
    ensureLocalDevice();
    return listDevices();
  }

  function addDevice({ deviceId, label = "", role = "PEER" } = {}) {
    const cleanId = String(deviceId || "").trim();
    if (!cleanId) {
      return { ok: false, error: "INVALID_DEVICE_ID" };
    }
    const nowMs = Number(nowFn());
    const existing = devices.get(cleanId);
    const entry = {
      deviceId: cleanId,
      label: String(label || existing?.label || cleanId).trim(),
      role: existing?.role || (role === "DESKTOP_PLUGIN" ? "DESKTOP_PLUGIN" : role === "PRIMARY" ? "PRIMARY" : "PEER"),
      status: DEVICE_STATUS.ACTIVE,
      pairedAtMs: existing?.pairedAtMs || nowMs,
      lastSeenAtMs: nowMs,
    };
    devices.set(cleanId, entry);
    persist();
    return { ok: true, device: { ...entry } };
  }

  function revokeDevice(deviceId) {
    const cleanId = String(deviceId || "").trim();
    if (!cleanId || cleanId === localDeviceId) {
      return { ok: false, error: "CANNOT_REVOKE_LOCAL_DEVICE" };
    }
    const existing = devices.get(cleanId);
    if (!existing) {
      return { ok: false, error: "DEVICE_NOT_FOUND" };
    }
    existing.status = DEVICE_STATUS.REVOKED;
    existing.lastSeenAtMs = Number(nowFn());
    devices.set(cleanId, existing);
    persist();
    return { ok: true, device: { ...existing } };
  }

  function isDeviceAuthorized(deviceId) {
    const cleanId = String(deviceId || "").trim();
    const existing = devices.get(cleanId);
    return Boolean(existing && existing.status === DEVICE_STATUS.ACTIVE);
  }

  function listDevices() {
    return Array.from(devices.values()).map((d) => ({ ...d }));
  }

  return {
    hydrate,
    addDevice,
    revokeDevice,
    isDeviceAuthorized,
    listDevices,
  };
}
