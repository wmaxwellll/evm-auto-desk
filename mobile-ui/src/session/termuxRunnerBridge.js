import fs from "node:fs";

export function evaluateBridgeHeartbeat(snapshot = null, { nowMs = Date.now(), staleAfterMs = 30_000 } = {}) {
  if (!snapshot || typeof snapshot !== "object") {
    return {
      status: "OFFLINE",
      connected: false,
      ageMs: null,
      runnerState: "unknown",
    };
  }

  const hbMs = Number(snapshot.lastHeartbeatMs ?? snapshot.heartbeatMs ?? snapshot.updatedAtMs ?? NaN);
  if (!Number.isFinite(hbMs)) {
    return {
      status: "OFFLINE",
      connected: false,
      ageMs: null,
      runnerState: snapshot.state || "unknown",
    };
  }

  const ageMs = Math.max(0, Number(nowMs) - hbMs);
  const isFresh = ageMs <= Number(staleAfterMs);

  return {
    status: isFresh ? "LIVE" : "STALE",
    connected: isFresh,
    ageMs,
    runnerState: snapshot.state || (isFresh ? "running" : "stale"),
  };
}

export function createTermuxRunnerBridgeClient({
  baseUrl = "http://127.0.0.1:8787",
  statusFilePath = null,
  staleAfterMs = 30_000,
  fetchFn = globalThis.fetch,
  nowFn = () => Date.now(),
} = {}) {
  async function readSnapshotFromFile() {
    if (!statusFilePath || !fs.existsSync(statusFilePath)) {
      return null;
    }
    const raw = await fs.promises.readFile(statusFilePath, "utf8");
    return JSON.parse(raw);
  }

  async function readSnapshotFromHttp() {
    if (typeof fetchFn !== "function") {
      return null;
    }
    const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
    const res = await fetchFn(`${normalizedBase}/status`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res || !res.ok) {
      throw new Error(`Bridge status HTTP ${res ? res.status : "error"}`);
    }
    return res.json();
  }

  async function getStatus() {
    const nowMs = Number(nowFn());
    let snapshot = null;
    let source = "none";

    try {
      snapshot = await readSnapshotFromHttp();
      if (snapshot) source = "http";
    } catch {
      snapshot = null;
    }

    if (!snapshot && statusFilePath) {
      try {
        snapshot = await readSnapshotFromFile();
        if (snapshot) source = "file";
      } catch {
        snapshot = null;
      }
    }

    const health = evaluateBridgeHeartbeat(snapshot, { nowMs, staleAfterMs });
    return {
      ...health,
      source,
      snapshot,
      checkedAtMs: nowMs,
    };
  }

  async function sendCommand(command, payload = {}) {
    if (!command || typeof command !== "string") {
      throw new Error("Bridge command name is required");
    }
    if (typeof fetchFn !== "function") {
      return {
        ok: false,
        command,
        error: "NO_FETCH_TRANSPORT",
      };
    }

    const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
    try {
      const res = await fetchFn(`${normalizedBase}/command`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ command, payload }),
      });
      if (!res || !res.ok) {
        return {
          ok: false,
          command,
          error: `HTTP_${res ? res.status : "ERROR"}`,
        };
      }
      const data = await res.json().catch(() => ({}));
      return {
        ok: true,
        command,
        data,
      };
    } catch (err) {
      return {
        ok: false,
        command,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    getStatus,
    sendCommand,
  };
}
