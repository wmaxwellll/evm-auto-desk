import fs from "fs";
import path from "path";
import crypto from "crypto";
import http from "http";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { ethers } from "ethers";
import { config } from "./config.js";
import { createVaultClient } from "./vault.js";
import { calcMaxAllocationWei } from "./risk.js";
import { startStatusServer } from "./server.js";
import { loadRule, saveRuleAtomic, validateRulePatch, evaluateRuleTick } from "./ruleEvaluator.js";

import { computeDryRunEvaluation } from "./runner-policy-helper.js";

let lastPolicyEvaluation = null;
function refreshPolicyEvaluation(params = {}) {
  lastPolicyEvaluation = computeDryRunEvaluation(params);
  return lastPolicyEvaluation;
}

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_PATH = path.join(__dirname, "..", "runner-state.json");
const CONTROL_PORT = Number(process.env.DESK_CONTROL_PORT || 8788);
const API_TOKEN = (process.env.DESK_API_TOKEN || "").trim();
const DRY_RUN = (process.env.DESK_DRY_RUN || "true").toLowerCase() !== "false";

function utcDayKey(unixSec = Math.floor(Date.now() / 1000)) {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

function loadRunnerState() {
  const today = utcDayKey();
  const fallback = {
    lastExecutionUnix: 0,
    executionsToday: 0,
    dayKey: today,
    killed: false,
    killedAtUnix: null,
    killReason: null,
    lastDecision: null,
    lastExecution: null
  };
  try {
    if (!fs.existsSync(STATE_PATH)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    const sameDay = parsed.dayKey === today;
    return {
      ...fallback,
      ...parsed,
      lastExecutionUnix: Number(parsed.lastExecutionUnix || 0),
      executionsToday: sameDay ? Number(parsed.executionsToday || 0) : 0,
      dayKey: today
    };
  } catch {
    return fallback;
  }
}

function saveRunnerStateAtomic(nextState) {
  const tmpPath = `${STATE_PATH}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, STATE_PATH);
}

let rule = loadRule();
let runnerMetrics = loadRunnerState();
saveRunnerStateAtomic(runnerMetrics);

let state = {
  healthy: false,
  lastTick: null,
  vaultOwner: null,
  maxPositionBps: 800,
  maxAllocationWei: "0",
  error: null,
  dryRun: DRY_RUN,
  killed: runnerMetrics.killed,
  ruleSummary: {
    ruleId: rule.ruleId,
    enabled: rule.enabled,
    dexName: rule.settlement?.dexName || null,
    lastDecision: runnerMetrics.lastDecision,
    lastExecution: runnerMetrics.lastExecution
  }
};

startStatusServer(() => state);

function isAuthorized(req) {
  if (!API_TOKEN) return false;
  const auth = req.headers["authorization"] || "";
  const xToken = req.headers["x-desk-token"] || "";
  return auth === `Bearer ${API_TOKEN}` || xToken === API_TOKEN;
}

function calcAmountOutMinimum(expectedOutWei, maxSlippageBps) {
  const expected = BigInt(expectedOutWei);
  if (expected < 0n) {
    throw new Error("expectedOutWei must be >= 0");
  }
  const bps = BigInt(maxSlippageBps ?? 100);
  if (bps < 0n || bps > 10000n) {
    throw new Error("maxSlippageBps must be between 0 and 10000");
  }
  return (expected * (10000n - bps)) / 10000n;
}

async function ensureErc20Allowance({ tokenAddress, ownerAddress, spenderAddress, amountWei, signer }) {
  const erc20 = new ethers.Contract(
    tokenAddress,
    [
      "function allowance(address owner, address spender) view returns (uint256)",
      "function approve(address spender, uint256 amount) returns (bool)"
    ],
    signer
  );
  const currentAllowance = BigInt(await erc20.allowance(ownerAddress, spenderAddress));
  if (currentAllowance >= amountWei) {
    return { approved: false, allowanceBefore: currentAllowance.toString(), txHash: null };
  }

  const autoApprove = (process.env.DESK_AUTO_APPROVE || "false").toLowerCase() === "true";
  if (!autoApprove) {
    throw new Error(
      `Insufficient ERC-20 allowance on ${tokenAddress} for ${spenderAddress}: have ${currentAllowance}, need ${amountWei} (set DESK_AUTO_APPROVE=true to auto-approve)`
    );
  }

  const approveTx = await erc20.approve(spenderAddress, amountWei);
  const receipt = await approveTx.wait(1);
  if (!receipt || receipt.status !== 1) {
    throw new Error(`ERC-20 approve failed: ${approveTx.hash}`);
  }
  return { approved: true, allowanceBefore: currentAllowance.toString(), txHash: approveTx.hash };
}

const QUOTER_ADDRESS = (process.env.DESK_QUOTER_ADDRESS || "").trim();
const QUOTER_FEE = Number(process.env.DESK_QUOTER_FEE || 3000);

async function fetchExpectedOutWei({ provider, rule, amountInWei }) {
  if (!QUOTER_ADDRESS || QUOTER_ADDRESS === ethers.ZeroAddress) {
    return null;
  }
  const tokenIn = rule.settlement?.tokenIn;
  const tokenOut = rule.settlement?.tokenOut;
  if (!tokenIn || tokenIn === ethers.ZeroAddress || !tokenOut || tokenOut === ethers.ZeroAddress) {
    return null;
  }

  const quoter = new ethers.Contract(
    QUOTER_ADDRESS,
    [
      "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
      "function quoteExactInputSingle(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint160 sqrtPriceLimitX96) external returns (uint256 amountOut)"
    ],
    provider
  );

  const amt = BigInt(amountInWei);
  if (amt <= 0n) return 0n;

  let raw;
  try {
    raw = await quoter.quoteExactInputSingle.staticCall({
      tokenIn,
      tokenOut,
      amountIn: amt,
      fee: QUOTER_FEE,
      sqrtPriceLimitX96: 0n
    });
  } catch {
    raw = await quoter["quoteExactInputSingle(address,address,uint24,uint256,uint160)"].staticCall(
      tokenIn,
      tokenOut,
      QUOTER_FEE,
      amt,
      0n
    );
  }

  const quoted = typeof raw === "bigint" ? raw : (raw?.amountOut ?? raw?.[0]);
  if (quoted === undefined || quoted === null) {
    throw new Error("Quoter returned empty amountOut");
  }
  return BigInt(quoted);
}

async function executeRuleDecision({ rule, decision, signer, nowSec, expectedOutWei = null }) {
  const amountWei = BigInt(decision.amountWei || "0");
  if (decision.action !== "execute" || amountWei <= 0n) {
    return null;
  }

  const routerAddr = rule.settlement?.routerAddress;
  const hasRouter = routerAddr && routerAddr !== ethers.ZeroAddress;
  const hasQuote = expectedOutWei !== null && expectedOutWei !== undefined;
  const quotedOutStr = hasQuote ? BigInt(expectedOutWei).toString() : null;
  const minOutStr = hasQuote
    ? calcAmountOutMinimum(expectedOutWei, rule.settlement?.maxSlippageBps ?? 100).toString()
    : null;

  if (DRY_RUN || !hasRouter || !signer) {
    return {
      mode: DRY_RUN ? "dry_run" : !hasRouter ? "blocked_zero_router" : "blocked_no_signer",
      txHash: null,
      amountWei: amountWei.toString(),
      expectedOutWei: quotedOutStr,
      amountOutMinimum: minOutStr,
      executedAtUnix: nowSec,
      recordedUsage: DRY_RUN
    };
  }

  const tokenIn = rule.settlement?.tokenIn;
  const tokenOut = rule.settlement?.tokenOut;
  if (!tokenIn || tokenIn === ethers.ZeroAddress || !tokenOut || tokenOut === ethers.ZeroAddress) {
    throw new Error("Configure non-zero settlement.tokenIn and settlement.tokenOut before live execution");
  }
  if (expectedOutWei === null || expectedOutWei === undefined) {
    throw new Error("Missing expectedOutWei quote for slippage-protected execution");
  }

  const amountOutMinimum = calcAmountOutMinimum(expectedOutWei, rule.settlement?.maxSlippageBps ?? 100);
  const signerAddress = await signer.getAddress();

  const allowanceCheck = await ensureErc20Allowance({
    tokenAddress: tokenIn,
    ownerAddress: signerAddress,
    spenderAddress: routerAddr,
    amountWei,
    signer
  });

  const iface = new ethers.Interface([
    "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) external payable returns (uint256 amountOut)"
  ]);
  const calldata = iface.encodeFunctionData("exactInputSingle", [{
    tokenIn,
    tokenOut,
    fee: 3000,
    recipient: signerAddress,
    amountIn: amountWei,
    amountOutMinimum,
    sqrtPriceLimitX96: 0n
  }]);

  const tx = await signer.sendTransaction({
    to: routerAddr,
    data: calldata,
    value: 0n
  });
  const receipt = await tx.wait(1);
  if (!receipt || receipt.status !== 1) {
    throw new Error(`Transaction reverted: ${tx.hash}`);
  }

  return {
    mode: "live",
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    amountWei: amountWei.toString(),
    expectedOutWei: quotedOutStr,
    amountOutMinimum: minOutStr,
    allowanceCheck,
    executedAtUnix: nowSec,
    recordedUsage: true
  };
}

const controlServer = http.createServer((req, res) => {
  const url = (req.url || "/").split("?")[0];

  if (req.method === "GET" && url === "/rule") {
    const lastExec = runnerMetrics.lastExecution;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      rule,
      dryRun: DRY_RUN,
      runnerState: runnerMetrics,
      lastDecision: runnerMetrics.lastDecision,
      lastExecution: lastExec,
      expectedOutWei: lastExec?.expectedOutWei ?? null,
      amountOutMinimum: lastExec?.amountOutMinimum ?? null
    }, null, 2));
    return;
  }

  if (req.method === "POST" && url === "/rule") {
    if (!isAuthorized(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      try {
        const patch = body ? JSON.parse(body) : {};
        const nextRule = validateRulePatch(rule, patch);
        saveRuleAtomic(nextRule);
        rule = nextRule;
        if (patch.enabled === true && runnerMetrics.killed) {
          runnerMetrics = { ...runnerMetrics, killed: false, killedAtUnix: null, killReason: null };
          saveRunnerStateAtomic(runnerMetrics);
        }
        tick().catch((e) => console.error("Immediate tick error:", e.message));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, rule }, null, 2));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (req.method === "POST" && url === "/kill") {
    if (!isAuthorized(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let reason = "manual_kill_switch";
      try {
        if (body) {
          const parsed = JSON.parse(body);
          if (typeof parsed.reason === "string" && parsed.reason.trim()) {
            reason = parsed.reason.trim().slice(0, 120);
          }
        }
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_json" }));
        return;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const disabledRule = { ...rule, enabled: false };
      saveRuleAtomic(disabledRule);
      rule = disabledRule;
      runnerMetrics = {
        ...runnerMetrics,
        killed: true,
        killedAtUnix: nowSec,
        killReason: reason
      };
      saveRunnerStateAtomic(runnerMetrics);
      tick().catch((e) => console.error("Kill tick error:", e.message));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, killed: true, reason, rule, runnerState: runnerMetrics }, null, 2));
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
});

controlServer.listen(CONTROL_PORT, "127.0.0.1", () => {
  console.log(`Rule control server listening on http://127.0.0.1:${CONTROL_PORT} (dryRun=${DRY_RUN})`);
});

let isTickRunning = false;

async function tick() {
  if (isTickRunning) return;
  isTickRunning = true;
  try {
    rule = loadRule();
    const { provider, signer, contract } = createVaultClient();
    const [owner, bps] = await Promise.all([
      contract.owner(),
      contract.maxPositionBps()
    ]);
    const targetAddr = signer ? await signer.getAddress() : owner;
    const balWei = await provider.getBalance(targetAddr);
    const capWei = calcMaxAllocationWei(balWei, Number(bps) / 10000);

    const nowSec = Math.floor(Date.now() / 1000);
    const today = utcDayKey(nowSec);
    const baseExecToday = runnerMetrics.dayKey === today ? Number(runnerMetrics.executionsToday || 0) : 0;

    const decision = evaluateRuleTick({
      rule,
      vaultState: { maxAllocationWei: capWei.toString() },
      runnerState: {
        lastExecutionUnix: runnerMetrics.lastExecutionUnix,
        executionsToday: baseExecToday
      },
      nowSec
    });

    let execResult = runnerMetrics.lastExecution;
    let nextLastExec = runnerMetrics.lastExecutionUnix;
    let nextExecToday = baseExecToday;

    if (decision.action === "execute") {
      const expectedOutWei = await fetchExpectedOutWei({
        provider,
        rule,
        amountInWei: decision.amountWei
      });
      execResult = await executeRuleDecision({ rule, decision, provider, signer, contract, nowSec, expectedOutWei });
      if (execResult?.recordedUsage) {
        nextLastExec = nowSec;
        nextExecToday += 1;
      }
    }

    runnerMetrics = {
      ...runnerMetrics,
      lastExecutionUnix: nextLastExec,
      executionsToday: nextExecToday,
      dayKey: today,
      lastDecision: decision,
      lastExecution: execResult
    };
    saveRunnerStateAtomic(runnerMetrics);

    state = {
      healthy: true,
      lastTick: new Date().toISOString(),
      vaultOwner: owner,
      maxPositionBps: Number(bps),
      maxAllocationWei: capWei.toString(),
      error: null,
      dryRun: DRY_RUN,
      killed: runnerMetrics.killed,
      ruleSummary: {
        ruleId: rule.ruleId,
        enabled: rule.enabled,
        dexName: rule.settlement?.dexName || null,
        lastDecision: decision,
        lastExecution: execResult
      }
    };
  } catch (err) {
    state = {
      ...state,
      healthy: false,
      lastTick: new Date().toISOString(),
      error: err.message
    };
  } finally {
    isTickRunning = false;
  }
}

tick();
setInterval(tick, config.pollIntervalMs);
