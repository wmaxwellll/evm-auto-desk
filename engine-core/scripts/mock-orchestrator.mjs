import http from "node:http";

const HOST = process.env.MOCK_HOST || "127.0.0.1";
const STATUS_PORT = Number(process.env.STATUS_PORT || 8787);
const RULE_PORT = Number(process.env.RULE_PORT || 8788);
const WORKFLOW_PORT = Number(process.env.WORKFLOW_PORT || 8789);
const DESK_TOKEN = process.env.DESK_TOKEN || "";

const BASE_SEPOLIA = 84532;
const ARB_SEPOLIA = 421614;
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const FLAGGED_SPENDER = "0x9999999999999999999999999999999999999999";

let tickCount = 0;

function isAuthorized(req) {
  if (!DESK_TOKEN) return true;
  const authHeader = req.headers["authorization"] || "";
  const tokenHeader = req.headers["x-desk-token"] || "";
  return authHeader === `Bearer ${DESK_TOKEN}` || tokenHeader === DESK_TOKEN;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function buildSafetyTelemetry(tick) {
  const flaggedTargets = tick % 4 === 2 ? [FLAGGED_SPENDER] : [];
  const idleDays = (tick * 15) % 105;
  return {
    idleDays,
    flaggedTargets,
    firewall: {
      flaggedTargets,
      lastCheckedAt: new Date().toISOString(),
    },
    deadMansSwitch: {
      idleDays,
      maxIdleDays: 90,
      enabled: true,
    },
  };
}

function buildWorkflowState(type = "PRICE_DROP_PCT", tick = 0) {
  const phase = tick % 5;
  const stepStatuses = ["pending", "pending", "pending"];
  const refs = [null, null, null];
  let runStatus = "running";
  let currentStepIndex = 0;

  if (phase >= 1) {
    stepStatuses[0] = "completed";
    refs[0] = `0xswap_${tick}`;
    currentStepIndex = 1;
  }
  if (phase >= 2) {
    stepStatuses[1] = "completed";
    refs[1] = `0xbridge_${tick}`;
    currentStepIndex = 2;
  }
  if (phase >= 3) {
    stepStatuses[2] = "completed";
    refs[2] = `0xsupply_${tick}`;
    runStatus = "completed";
    currentStepIndex = 2;
  }
  if (phase === 4) {
    stepStatuses[0] = "completed";
    refs[0] = `0xswap_${tick}`;
    stepStatuses[1] = "blocked";
    runStatus = "paused_on_guard";
    currentStepIndex = 1;
  }

  return {
    runId: `wf-${type.toLowerCase()}-001`,
    ruleId: `rule-${type.toLowerCase()}`,
    status: runStatus,
    currentStepIndex,
    updatedAt: new Date().toISOString(),
    steps: [
      {
        index: 0,
        kind: "SWAP",
        chainId: BASE_SEPOLIA,
        status: stepStatuses[0],
        txRef: refs[0],
        error: null,
        description: "Swap USDC -> WETH on Base Sepolia",
      },
      {
        index: 1,
        kind: "BRIDGE",
        chainId: ARB_SEPOLIA,
        status: stepStatuses[1],
        txRef: refs[1],
        error:
          stepStatuses[1] === "blocked"
            ? "Bridge target not in active session allowlist"
            : null,
        description: "Bridge WETH to Arbitrum Sepolia",
      },
      {
        index: 2,
        kind: "SUPPLY",
        chainId: ARB_SEPOLIA,
        status: stepStatuses[2],
        txRef: refs[2],
        error: null,
        description: "Supply collateral on Arbitrum Sepolia",
      },
    ],
  };
}

function buildStatusPayload(tick) {
  const currentPrice = tick % 2 === 0 ? 2980 : 3010;
  const referencePrice = 3200;
  const gasGwei = tick % 3 === 0 ? 2.1 : 4.2;
  const expectedOutWei = "1000000";
  const safety = buildSafetyTelemetry(tick);

  return {
    dryRun: true,
    currentPrice,
    referencePrice,
    gasGwei,
    idleDays: safety.idleDays,
    flaggedTargets: safety.flaggedTargets,
    firewall: safety.firewall,
    deadMansSwitch: safety.deadMansSwitch,
    maxSlippageBps: 100,
    expectedOutWei,
    maxAllocationWei: "1000000000000000000",
    runnerState: {
      lastTick: new Date().toISOString(),
      idleDays: safety.idleDays,
      flaggedTargets: safety.flaggedTargets,
      executionsToday: Math.floor(tick / 3),
      lastExecutionUnix: Math.floor(Date.now() / 1000),
      lastDecision: {
        action: "execute",
        reason: `price_${currentPrice}_vs_ref_${referencePrice}_gas_${gasGwei}`,
        amountWei: "250000000",
      },
      lastExecution: {
        mode: "dry_run",
        expectedOutWei,
        txHash: null,
      },
    },
  };
}

function evaluateMockRule(type, status, safety) {
  if (type === "PRICE_DROP_PCT") {
    const matched =
      ((status.referencePrice - status.currentPrice) / status.referencePrice) * 100 >= 6;
    return {
      matched,
      reason: matched
        ? `mock_trigger_matched_${type}`
        : `mock_trigger_waiting_${type}`,
    };
  }
  if (type === "GAS_CEILING") {
    const matched = status.gasGwei <= 5;
    return {
      matched,
      reason: matched ? `gas_${status.gasGwei}_lte_5` : `gas_${status.gasGwei}_gt_5`,
    };
  }
  if (type === "AUTO_REVOKE_EXPLOIT") {
    const matched = safety.flaggedTargets.includes(FLAGGED_SPENDER.toLowerCase());
    return {
      matched,
      reason: matched
        ? `exploit_flag_matched_${FLAGGED_SPENDER}`
        : "no_exploit_flag",
    };
  }
  if (type === "DEAD_MANS_SWITCH") {
    const matched = safety.idleDays >= 90;
    return {
      matched,
      reason: `idle_${safety.idleDays}d_vs_90d`,
    };
  }
  return { matched: false, reason: `mock_trigger_waiting_${type}` };
}

function buildRulePayload(type = "PRICE_DROP_PCT", tick = 0) {
  const status = buildStatusPayload(tick);
  const safety = buildSafetyTelemetry(tick);
  const evaluation = evaluateMockRule(type, status, safety);

  return {
    rule: {
      id: `rule-${type.toLowerCase()}`,
      enabled: true,
      dryRun: true,
      trigger: {
        type,
        params: {
          referencePrice: status.referencePrice,
          currentPrice: status.currentPrice,
          thresholdPct: 6,
          maxGasGwei: 5,
          currentGasGwei: status.gasGwei,
          peakPrice: 3500,
          trailPct: 4,
          spender: FLAGGED_SPENDER,
          flaggedTargets: safety.flaggedTargets,
          maxIdleDays: 90,
          idleDays: safety.idleDays,
          enabled: true,
        },
      },
      settlement: {
        maxSlippageBps: 100,
        amountInWei: "250000000",
      },
      caps: {
        maxAllocationWei: "1000000000000000000",
      },
      sessionPolicy: {
        maxSpendWei: "1000000000",
        allowedTargets: [WETH_BASE],
        maxGasGwei: 15,
      },
    },
    evaluation,
  };
}

function createServer(port, handler) {
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,OPTIONS",
        "Access-Control-Allow-Headers": "Authorization,x-desk-token,Content-Type",
      });
      res.end();
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }

    const urlObj = new URL(req.url || "/", `http://${HOST}:${port}`);
    handler(urlObj, res);
  });

  server.listen(port, HOST, () => {
    console.log(`[mock-orchestrator] listening on http://${HOST}:${port}${urlPathHint(port)}`);
  });
  return server;
}

function urlPathHint(port) {
  if (port === STATUS_PORT) return "/status";
  if (port === RULE_PORT) return "/rule";
  if (port === WORKFLOW_PORT) return "/workflow/run";
  return "";
}

setInterval(() => {
  tickCount += 1;
}, 2000);

createServer(STATUS_PORT, (_urlObj, res) => {
  sendJson(res, 200, buildStatusPayload(tickCount));
});

createServer(RULE_PORT, (urlObj, res) => {
  const type = urlObj.searchParams.get("type") || "PRICE_DROP_PCT";
  sendJson(res, 200, buildRulePayload(type, tickCount));
});

createServer(WORKFLOW_PORT, (urlObj, res) => {
  const type = urlObj.searchParams.get("type") || "PRICE_DROP_PCT";
  sendJson(res, 200, { workflowRun: buildWorkflowState(type, tickCount) });
});
