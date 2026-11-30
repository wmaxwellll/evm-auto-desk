import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createTermuxRunnerBridgeClient,
  evaluateBridgeHeartbeat,
} from "../../src/session/termuxRunnerBridge.js";

test("evaluateBridgeHeartbeat classifies LIVE, STALE, and OFFLINE snapshots", () => {
  assert.equal(evaluateBridgeHeartbeat(null, { nowMs: 100_000 }).status, "OFFLINE");
  assert.equal(
    evaluateBridgeHeartbeat({ state: "running", lastHeartbeatMs: 90_000 }, { nowMs: 100_000, staleAfterMs: 30_000 }).status,
    "LIVE"
  );
  assert.equal(
    evaluateBridgeHeartbeat({ state: "running", lastHeartbeatMs: 50_000 }, { nowMs: 100_000, staleAfterMs: 30_000 }).status,
    "STALE"
  );
});

test("createTermuxRunnerBridgeClient reads HTTP status, falls back to status file, and sends commands", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "termux-bridge-"));
  const statusFilePath = path.join(tmpDir, "heartbeat.json");
  fs.writeFileSync(
    statusFilePath,
    JSON.stringify({ state: "running", lastHeartbeatMs: 95_000, activeRules: 2 })
  );

  const posted = [];
  const client = createTermuxRunnerBridgeClient({
    baseUrl: "http://127.0.0.1:8787",
    statusFilePath,
    staleAfterMs: 30_000,
    nowFn: () => 100_000,
    fetchFn: async (url, init) => {
      if (url.endsWith("/status")) {
        throw new Error("ECONNREFUSED");
      }
      posted.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        json: async () => ({ accepted: true }),
      };
    },
  });

  const fileStatus = await client.getStatus();
  assert.equal(fileStatus.status, "LIVE");
  assert.equal(fileStatus.source, "file");

  const cmdRes = await client.sendCommand("pause", { reason: "user_toggle" });
  assert.equal(cmdRes.ok, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.command, "pause");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
