import { simulateStepPreflight, unwindWorkflowRun } from "../../engine-core/src/workflows/crossChainWorkflowEngine.js";
import { evaluateTrailingAndBracketRule } from "../src/engine/ruleEvaluator.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import {
  DEFAULT_TEST_RULE_PRESETS,
  normalizeCardState,
} from "../src/engine/cardStateNormalizer.js";
import { evaluateSendCallsPreflight } from "../src/session/preflightPolicyGuard.js";
import {
  renewSessionPermission,
  validateSessionPermission,
} from "../src/session/sessionKeyClient.js";
import { buildActionCalls } from "../src/adapters/calldataEncoder.js";
import {
  createWorkflowRun,
  advanceWorkflowRun,
} from "../../engine-core/src/workflows/crossChainWorkflowEngine.js";
import { evaluateTrigger } from "../../engine-core/src/watcher/ruleWatcherService.js";

const ENGINE_SCRIPT = path.resolve(
  process.env.ENGINE_SCRIPT || path.resolve(import.meta.dirname, "../../engine-core/scripts/mock-orchestrator.mjs")
);
const STATUS_PORT = Number(process.env.SMOKE_STATUS_PORT || 18787);
const RULE_PORT = Number(process.env.SMOKE_RULE_PORT || 18788);
const WORKFLOW_PORT = Number(process.env.SMOKE_WORKFLOW_PORT || 18789);
const HOST = "127.0.0.1";

const statusUrl = `http://${HOST}:${STATUS_PORT}/status`;
const ruleUrl = `http://${HOST}:${RULE_PORT}/rule?type=PRICE_DROP_PCT`;
const workflowUrl = `http://${HOST}:${WORKFLOW_PORT}/workflow/run?type=PRICE_DROP_PCT`;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, attempts = 30) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Wait for child process to bind port
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for mock orchestrator at ${url}`);
}

const child = spawn(process.execPath, [ENGINE_SCRIPT], {
  env: {
    ...process.env,
    MOCK_HOST: HOST,
    STATUS_PORT: String(STATUS_PORT),
    RULE_PORT: String(RULE_PORT),
    WORKFLOW_PORT: String(WORKFLOW_PORT),
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderrBuf = "";
child.stderr.on("data", (chunk) => {
  stderrBuf += chunk.toString();
});

try {
  await waitForServer(statusUrl);

  const [statusRes, ruleRes, wfRes] = await Promise.all([
    fetch(statusUrl),
    fetch(ruleUrl),
    fetch(workflowUrl),
  ]);

  assert.equal(statusRes.status, 200);
  assert.equal(ruleRes.status, 200);
  assert.equal(wfRes.status, 200);

  const [statusJson, ruleJson, workflowJson] = await Promise.all([
    statusRes.json(),
    ruleRes.json(),
    wfRes.json(),
  ]);

  const nowMs = Date.now();
  const card = normalizeCardState(
    statusJson,
    ruleJson,
    null,
    DEFAULT_TEST_RULE_PRESETS.PRICE_DROP_PCT,
    nowMs
  );

  assert.equal(card.connection.healthy, true);
  assert.equal(card.quote.expectedOutRaw, "1000000");
  assert.equal(card.quote.amountOutMinimumRaw, "990000");
  assert.ok(Array.isArray(workflowJson.workflowRun?.steps));
  assert.equal(workflowJson.workflowRun.steps.length, 3);

  const baseSwapTarget = "0x4200000000000000000000000000000000000006";
  const arbBridgeTarget = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1";
  const arbSupplyTarget = "0x794a61358d6845594f94dc1db02a252b5b4814ad";
  const riskySpender = "0x9999999999999999999999999999999999999999";

  const activeSession = {
    account: "0x1111111111111111111111111111111111111111",
    chainId: card._activeRule.chainId,
    permissionId: "perm-initial-01",
    status: "granted",
    revoked: false,
    expiresAt: new Date(nowMs + 3600_000).toISOString(),
    spendLimitWei: "1000000000",
    allowedTargets: [baseSwapTarget],
  };

  const validCalls = buildActionCalls({
    actionType: "SWAP",
    plan: { amountWei: card._amountInRaw, targetContract: baseSwapTarget },
    fallbackTarget: baseSwapTarget,
  });

  const allowedResult = evaluateSendCallsPreflight({
    rule: card._activeRule,
    session: activeSession,
    calls: validCalls,
    expectedOutWei: card._expectedOutRaw,
    amountOutMinimumWei: card._amountOutMinimumRaw,
    nowMs,
  });
  assert.equal(allowedResult.allowed, true);

  const revokedResult = evaluateSendCallsPreflight({
    rule: card._activeRule,
    session: { ...activeSession, revoked: true, status: "revoked" },
    calls: validCalls,
    expectedOutWei: card._expectedOutRaw,
    amountOutMinimumWei: card._amountOutMinimumRaw,
    nowMs,
  });
  assert.equal(revokedResult.allowed, false);
  assert.equal(revokedResult.stage, "session");

  // Expired session is blocked by validation and preflight
  const expiredSession = {
    ...activeSession,
    expiresAt: new Date(nowMs - 5000).toISOString(),
  };
  assert.equal(validateSessionPermission(expiredSession, nowMs).valid, false);
  const expiredPreflight = evaluateSendCallsPreflight({
    rule: card._activeRule,
    session: expiredSession,
    calls: validCalls,
    expectedOutWei: card._expectedOutRaw,
    amountOutMinimumWei: card._amountOutMinimumRaw,
    nowMs,
  });
  assert.equal(expiredPreflight.allowed, false);
  assert.equal(expiredPreflight.stage, "session");
  assert.match(expiredPreflight.reason, /expired/i);

  // Renewing the expired session restores active validation and passes preflight
  const renewedSession = await renewSessionPermission(expiredSession, {
    rule: card._activeRule,
    ttlMs: 3600_000,
    nowMs,
  });
  assert.equal(renewedSession.previousPermissionId, "perm-initial-01");
  assert.ok(typeof renewedSession.renewedAt === "string");
  assert.ok(Date.parse(renewedSession.expiresAt) > nowMs);
  assert.equal(validateSessionPermission(renewedSession, nowMs).valid, true);

  const postRenewalPreflight = evaluateSendCallsPreflight({
    rule: card._activeRule,
    session: renewedSession,
    calls: validCalls,
    expectedOutWei: card._expectedOutRaw,
    amountOutMinimumWei: card._amountOutMinimumRaw,
    nowMs,
  });
  assert.equal(postRenewalPreflight.allowed, true);

  // Cross-chain workflow: step 0 completes on Base Sepolia, step 1 blocks on guard
  const initialRun = createWorkflowRun({
    runId: "wf-smoke-xchain-01",
    ruleId: card._activeRule.id,
    idempotencyKey: "idem-smoke-xchain-01",
    createdAtMs: nowMs,
    steps: [
      { kind: "SWAP", chainId: 84532, to: baseSwapTarget, valueWei: "250000000", data: "0x01" },
      { kind: "BRIDGE", chainId: 84532, to: arbBridgeTarget, valueWei: "0", data: "0x02" },
      { kind: "SUPPLY", chainId: 84532, to: arbSupplyTarget, valueWei: "0", data: "0x03" },
    ],
  });

  const guardedRun = await advanceWorkflowRun({
    run: initialRun,
    rule: card._activeRule,
    session: renewedSession,
    market: { gasGwei: 2.5 },
    nowMs,
    dispatchStepFn: async (step) => ({ txRef: `0xsim_${step.kind.toLowerCase()}` }),
  });

  assert.equal(guardedRun.steps[0].status, "completed");
  assert.equal(guardedRun.steps[0].txRef, "0xsim_swap");
  assert.equal(guardedRun.steps[1].status, "blocked");
  assert.match(guardedRun.steps[1].error, /not_in_allowlist/i);
  assert.equal(guardedRun.steps[2].status, "pending");
  assert.equal(guardedRun.status, "paused_on_guard");

  // Resume workflow after allowlisting Arbitrum bridge and supply targets
  const expandedSession = {
    ...renewedSession,
    allowedTargets: [baseSwapTarget, arbBridgeTarget, arbSupplyTarget],
  };
  const expandedRule = {
    ...card._activeRule,
    sessionPolicy: {
      ...card._activeRule.sessionPolicy,
      allowedTargets: [baseSwapTarget, arbBridgeTarget, arbSupplyTarget],
    },
  };

  const completedRun = await advanceWorkflowRun({
    run: guardedRun,
    rule: expandedRule,
    session: expandedSession,
    market: { gasGwei: 2.5 },
    nowMs: nowMs + 1000,
    dispatchStepFn: async (step) => ({ txRef: `0xsim_${step.kind.toLowerCase()}` }),
  });

  assert.equal(completedRun.status, "completed");
  assert.deepEqual(
    completedRun.steps.map((s) => s.status),
    ["completed", "completed", "completed"]
  );

  // AUTO_REVOKE_EXPLOIT: clean baseline vs flagged spender match
  const revokeRule = {
    trigger: { type: "AUTO_REVOKE_EXPLOIT", params: { spender: riskySpender } },
  };
  const cleanRevoke = evaluateTrigger(revokeRule, { flaggedTargets: [baseSwapTarget] });
  assert.equal(cleanRevoke.matched, false);

  const hitRevoke = evaluateTrigger(revokeRule, {
    flaggedTargets: [riskySpender.toUpperCase()],
  });
  assert.equal(hitRevoke.matched, true);
  assert.match(hitRevoke.reason, /exploit_flag_matched/i);

  // DEAD_MANS_SWITCH: active/short idle vs 90+ days idle match
  const dmsRule = {
    trigger: { type: "DEAD_MANS_SWITCH", params: { maxIdleDays: 90, enabled: true } },
  };
  const activeDms = evaluateTrigger(dmsRule, { idleDays: 14 });
  assert.equal(activeDms.matched, false);

  const triggeredDms = evaluateTrigger(dmsRule, { idleDays: 92 });
  assert.equal(triggeredDms.matched, true);
  assert.equal(triggeredDms.reason, "idle_92d_vs_90d");

  // 1. Step preflight check
  const stepPreflight = await simulateStepPreflight({
    step: { kind: "SWAP", chainId: 84532, to: baseSwapTarget, valueWei: "250000000", data: "0x01" },
    rule: expandedRule,
    session: expandedSession,
    market: { gasGwei: 2.5 },
    nowMs: nowMs + 1500,
  });
  assert.equal(stepPreflight.ok, true);

  // 2. Saga unwind check
  const unwoundRun = await unwindWorkflowRun(completedRun, {
    nowMs: nowMs + 2000,
    executeCompensationFn: async (step) => ({ txRef: `0xunwind_${step.kind.toLowerCase()}` }),
  });
  assert.ok(unwoundRun);
  assert.equal(unwoundRun.status, "rolled_back");

  // 3. Trailing-stop and bracket evaluation check
  const trailingHit = evaluateTrailingAndBracketRule(
    {
      trigger: {
        type: "TRAILING_STOP_BRACKET",
        params: {
          trailPct: 10,
          takeProfitPrice: 125,
          stopLossPrice: 90,
        },
      },
    },
    { price: 107, highWaterMark: 120 }
  );
  assert.equal(trailingHit.matched, true);

  console.log("SMOKE TEST PASSED:", {
    status: statusRes.status,
    expectedOut: card.quote.expectedOutFormatted,
    minOut: card.quote.amountOutMinimumFormatted,
    workflowSteps: workflowJson.workflowRun.steps.map((s) => `${s.kind}:${s.status}`),
    preflightAllowed: allowedResult.allowed,
    revokedBlockedStage: revokedResult.stage,
    expiredBlockedReason: expiredPreflight.reason,
    postRenewalAllowed: postRenewalPreflight.allowed,
    guardedWorkflowStatus: guardedRun.status,
    resumedWorkflowStatus: completedRun.status,
    autoRevokeHit: hitRevoke.matched,
    deadMansSwitchHit: triggeredDms.matched,
  });
} finally {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      delay(1500).then(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }),
    ]);
  }
  if (stderrBuf.trim()) {
    console.error("[mock stderr]", stderrBuf.trim());
  }
}
