import dotenv from "dotenv";
import { buildUiCardState } from "./uiCardState.js";

dotenv.config();

const statusPort = process.env.DESK_STATUS_PORT || 8787;
const controlPort = process.env.DESK_CONTROL_PORT || 8788;
const statusUrl = (process.env.DESK_STATUS_URL || `http://127.0.0.1:${statusPort}`).replace(/\/+$/, "");
const controlUrl = (process.env.DESK_CONTROL_URL || `http://127.0.0.1:${controlPort}`).replace(/\/+$/, "");
const token = (process.env.DESK_API_TOKEN || "").trim();

async function request(url, { method = "GET", body, auth = false } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (auth) {
    if (!token) {
      throw new Error("Missing DESK_API_TOKEN in .env");
    }
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000)
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    throw new Error(`${method} ${url} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

const [cmd, arg1, arg2] = process.argv.slice(2);

switch (cmd) {
  case "status":
    console.log(JSON.stringify(await request(`${statusUrl}/status`), null, 2));
    break;
  case "rule":
    console.log(JSON.stringify(await request(`${controlUrl}/rule`), null, 2));
    break;
  case "set-rule": {
    const patch = arg1 ? JSON.parse(arg1) : {};
    console.log(JSON.stringify(await request(`${controlUrl}/rule`, { method: "POST", body: patch, auth: true }), null, 2));
    break;
  }
  case "kill": {
    const reason = arg1 || "termux_cli_kill";
    console.log(JSON.stringify(await request(`${controlUrl}/kill`, { method: "POST", body: { reason }, auth: true }), null, 2));
    break;
  }
  case "card": {
    const inDec = Number(arg1 ?? 18);
    const outDec = Number(arg2 ?? 6);
    const [status, rulePayload] = await Promise.all([
      request(`${statusUrl}/status`),
      request(`${controlUrl}/rule`)
    ]);
    console.log(JSON.stringify(buildUiCardState({
      status,
      rulePayload,
      tokenInDecimals: inDec,
      tokenOutDecimals: outDec
    }), null, 2));
    break;
  }
  default:
    console.error("Usage: node src/cli.js <status|rule|set-rule '<json>'|kill '<reason>'>");
    process.exit(1);
}
