import { RULE_STATUS, createRule } from "./ruleSchema.js";
import { evaluateRule } from "./ruleEvaluator.js";
import { computeAmountOutMinimumWei } from "../session/preflightPolicyGuard.js";
import { DEFAULT_SESSION_TTL_MS } from "../session/sessionKeyClient.js";

const TESTNET_CHAIN_ID = 84532;
const BASE_TARGETS = ["0x4200000000000000000000000000000000000006"];

export const DEFAULT_TEST_RULE_PRESETS = {
  PRICE_DROP_PCT: {
    ...createRule({
      id: "rule-price-drop-6pct",
      name: "ETH Drop 6% Guard",
      chainId: TESTNET_CHAIN_ID,
      triggerType: "PRICE_DROP_PCT",
      params: {
        referencePrice: 3200,
        currentPrice: 2980,
        thresholdPct: 6,
      },
      actionType: "SWAP",
      actionParams: {
        sourceToken: "USDC",
        targetToken: "WETH",
        allocationPct: 25,
      },
      sessionPolicy: {
        expiresAt: new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString(),
        maxSpendWei: "1000000000",
        allowedTargets: BASE_TARGETS,
        maxGasGwei: 15,
      },
    }),
    status: RULE_STATUS.ACTIVE,
  },
  GAS_CEILING: {
    ...createRule({
      id: "rule-gas-ceiling-5gwei",
      name: "Low Gas (≤5 Gwei) Window",
      chainId: TESTNET_CHAIN_ID,
      triggerType: "GAS_CEILING",
      params: {
        maxGasGwei: 5,
        currentGasGwei: 2.4,
      },
      actionType: "REVOKE_APPROVAL",
      actionParams: {
        spender: BASE_TARGETS[0],
      },
      sessionPolicy: {
        expiresAt: new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString(),
        maxSpendWei: "1000000000",
        allowedTargets: BASE_TARGETS,
        maxGasGwei: 15,
      },
    }),
    status: RULE_STATUS.ACTIVE,
  },
  TRAILING_STOP: {
    ...createRule({
      id: "rule-trailing-stop-4pct",
      name: "Trailing Stop 4% Off Peak",
      chainId: TESTNET_CHAIN_ID,
      triggerType: "TRAILING_STOP",
      params: {
        peakPrice: 3500,
        currentPrice: 3340,
        trailPct: 4,
      },
      actionType: "TRAILING_STOP_EXIT",
      actionParams: {
        destinationChainId: TESTNET_CHAIN_ID,
      },
      sessionPolicy: {
        expiresAt: new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString(),
        maxSpendWei: "1000000000",
        allowedTargets: BASE_TARGETS,
        maxGasGwei: 15,
      },
    }),
    status: RULE_STATUS.ACTIVE,
  },
  AUTO_REVOKE_EXPLOIT: {
    ...createRule({
      id: "rule-auto-revoke-exploit",
      name: "Auto-Revoke Exploit Firewall",
      chainId: TESTNET_CHAIN_ID,
      triggerType: "AUTO_REVOKE_EXPLOIT",
      params: {
        spender: BASE_TARGETS[0],
        flaggedTargets: [],
      },
      actionType: "REVOKE_APPROVAL",
      actionParams: {
        spender: BASE_TARGETS[0],
      },
      sessionPolicy: {
        expiresAt: new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString(),
        maxSpendWei: "0",
        allowedTargets: BASE_TARGETS,
        maxGasGwei: 20,
      },
    }),
    status: RULE_STATUS.ACTIVE,
  },
  DEAD_MANS_SWITCH: {
    ...createRule({
      id: "rule-dead-mans-switch-90d",
      name: "Dead-Man's Switch (90d Idle)",
      chainId: TESTNET_CHAIN_ID,
      triggerType: "DEAD_MANS_SWITCH",
      params: {
        maxIdleDays: 90,
        idleDays: 12,
        enabled: true,
      },
      actionType: "SWEEP_COLD",
      actionParams: {
        destinationAddress: BASE_TARGETS[0],
      },
      sessionPolicy: {
        expiresAt: new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString(),
        maxSpendWei: "1000000000",
        allowedTargets: BASE_TARGETS,
        maxGasGwei: 15,
      },
    }),
    status: RULE_STATUS.ACTIVE,
  },
};

function toNumberOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function formatUnits6(rawVal, decimals = 18, precision = 6) {
  if (rawVal === null || rawVal === undefined) return null;
  const neg = String(rawVal).startsWith("-");
  const digits = BigInt(neg ? String(rawVal).slice(1) : String(rawVal));
  const scale = 10n ** BigInt(decimals);
  const whole = digits / scale;
  const fracScale = 10n ** BigInt(precision);
  const frac = ((digits % scale) * fracScale) / scale;
  const fracStr = frac.toString().padStart(precision, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

function extractSlippageBps(statusJson, ruleJson, clientRule) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const runnerState = statusJson?.runnerState ?? {};
  const lastExec = statusJson?.lastExecution ?? runnerState?.lastExecution ?? {};
  const lastDecision = statusJson?.lastDecision ?? runnerState?.lastDecision ?? {};

  const candidate =
    toNumberOrNull(statusJson?.maxSlippageBps) ??
    toNumberOrNull(ruleJson?.maxSlippageBps) ??
    toNumberOrNull(rule?.settlement?.maxSlippageBps) ??
    toNumberOrNull(rule?.maxSlippageBps) ??
    toNumberOrNull(lastExec?.maxSlippageBps) ??
    toNumberOrNull(lastDecision?.maxSlippageBps) ??
    toNumberOrNull(clientRule?.settlement?.maxSlippageBps);

  return candidate != null && candidate >= 0 ? candidate : 100;
}

function extractQuoteBounds(statusJson, ruleJson, maxSlippageBps) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const runnerState = statusJson?.runnerState ?? {};
  const lastExec = statusJson?.lastExecution ?? runnerState?.lastExecution ?? {};
  const lastDecision = statusJson?.lastDecision ?? runnerState?.lastDecision ?? {};
  const quoteObj =
    statusJson?.quote ?? runnerState?.quote ?? lastExec?.quote ?? lastDecision?.quote ?? {};

  const expectedOutRaw =
    statusJson?.expectedOutWei ??
    ruleJson?.expectedOutWei ??
    quoteObj?.expectedOutWei ??
    lastExec?.expectedOutWei ??
    runnerState?.expectedOutWei ??
    lastDecision?.expectedOutWei ??
    null;

  const explicitMinOutRaw =
    statusJson?.amountOutMinimum ??
    statusJson?.amountOutMinimumWei ??
    ruleJson?.amountOutMinimum ??
    quoteObj?.amountOutMinimum ??
    quoteObj?.amountOutMinimumWei ??
    lastExec?.amountOutMinimum ??
    lastExec?.amountOutMinimumWei ??
    runnerState?.amountOutMinimum ??
    lastDecision?.amountOutMinimum ??
    null;

  const amountOutMinimumRaw =
    explicitMinOutRaw != null && String(explicitMinOutRaw) !== ""
      ? String(explicitMinOutRaw)
      : expectedOutRaw != null && String(expectedOutRaw) !== ""
        ? computeAmountOutMinimumWei(String(expectedOutRaw), maxSlippageBps)
        : null;

  const amountInRaw =
    statusJson?.amountInWei ??
    quoteObj?.amountInWei ??
    lastDecision?.amountWei ??
    rule?.settlement?.amountInWei ??
    "250000000";

  return {
    amountInRaw: String(amountInRaw),
    expectedOutRaw:
      expectedOutRaw != null && String(expectedOutRaw) !== ""
        ? String(expectedOutRaw)
        : null,
    amountOutMinimumRaw,
  };
}

function normalizeFlaggedList(val) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  for (const item of val) {
    if (typeof item !== "string" || !item.trim()) continue;
    const clean = item.trim().toLowerCase();
    seen.add(clean.startsWith("0x") ? clean : `0x${clean}`);
  }
  return Array.from(seen);
}

function extractSafetyTelemetry(statusJson, ruleJson, clientRule) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const runnerState = statusJson?.runnerState ?? {};
  const lastDecision = statusJson?.lastDecision ?? runnerState?.lastDecision ?? {};
  const triggerCfg = rule?.trigger ?? rule?.triggerParams ?? {};
  const dmsObj =
    statusJson?.deadMansSwitch ??
    runnerState?.deadMansSwitch ??
    lastDecision?.deadMansSwitch ??
    rule?.deadMansSwitch ??
    {};
  const firewallObj =
    statusJson?.firewall ??
    runnerState?.firewall ??
    lastDecision?.firewall ??
    rule?.firewall ??
    {};

  const idleDays =
    toNumberOrNull(statusJson?.idleDays) ??
    toNumberOrNull(runnerState?.idleDays) ??
    toNumberOrNull(lastDecision?.idleDays) ??
    toNumberOrNull(dmsObj?.idleDays) ??
    toNumberOrNull(triggerCfg?.idleDays) ??
    clientRule?.trigger?.params?.idleDays ??
    0;

  const flaggedCandidates = [
    statusJson?.flaggedTargets,
    statusJson?.flaggedSpenders,
    runnerState?.flaggedTargets,
    runnerState?.flaggedSpenders,
    lastDecision?.flaggedTargets,
    firewallObj?.flaggedTargets,
    firewallObj?.flaggedSpenders,
    ruleJson?.flaggedTargets,
    triggerCfg?.flaggedTargets,
    clientRule?.trigger?.params?.flaggedTargets,
  ];

  const flaggedSource = flaggedCandidates.find((arr) => Array.isArray(arr)) ?? [];
  const flaggedTargets = normalizeFlaggedList(flaggedSource);

  return {
    idleDays,
    flaggedTargets,
  };
}

function extractLiveTelemetry(statusJson, ruleJson, clientRule) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const runnerState = statusJson?.runnerState ?? {};
  const lastDecision = statusJson?.lastDecision ?? runnerState?.lastDecision ?? {};
  const triggerCfg = rule?.trigger ?? rule?.triggerParams ?? {};

  const currentPrice =
    toNumberOrNull(statusJson?.currentPrice) ??
    toNumberOrNull(runnerState?.currentPrice) ??
    toNumberOrNull(lastDecision?.currentPrice) ??
    toNumberOrNull(triggerCfg?.currentPrice) ??
    clientRule.trigger.params.currentPrice;

  const referencePrice =
    toNumberOrNull(statusJson?.referencePrice) ??
    toNumberOrNull(runnerState?.referencePrice) ??
    toNumberOrNull(triggerCfg?.referencePrice) ??
    clientRule.trigger.params.referencePrice;

  const thresholdPct =
    toNumberOrNull(triggerCfg?.thresholdPct) ??
    toNumberOrNull(rule?.thresholdPct) ??
    clientRule.trigger.params.thresholdPct;

  const gasGwei =
    toNumberOrNull(statusJson?.gasGwei) ??
    toNumberOrNull(runnerState?.gasGwei) ??
    toNumberOrNull(lastDecision?.gasGwei) ??
    (clientRule.trigger.type === "GAS_CEILING"
      ? clientRule.trigger.params.currentGasGwei ?? 2.4
      : 4.5);

  const maxGasGwei =
    toNumberOrNull(rule?.sessionPolicy?.maxGasGwei) ??
    toNumberOrNull(rule?.maxGasGwei) ??
    clientRule.sessionPolicy.maxGasGwei;

  const safety = extractSafetyTelemetry(statusJson, ruleJson, clientRule);

  return {
    currentPrice,
    referencePrice,
    thresholdPct,
    gasGwei,
    maxGasGwei,
    idleDays: safety.idleDays,
    flaggedTargets: safety.flaggedTargets,
  };
}

function buildActiveClientRule(statusJson, ruleJson, clientRule) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const live = extractLiveTelemetry(statusJson, ruleJson, clientRule);
  const maxSlippageBps = extractSlippageBps(statusJson, ruleJson, clientRule);
  const tType = clientRule.trigger.type;

  const updatedParams = {
    ...clientRule.trigger.params,
    ...(tType === "PRICE_DROP_PCT"
      ? {
          referencePrice: live.referencePrice,
          currentPrice: live.currentPrice,
          thresholdPct: live.thresholdPct,
        }
      : {}),
    ...(tType === "GAS_CEILING"
      ? {
          currentGasGwei: live.gasGwei,
        }
      : {}),
    ...(tType === "AUTO_REVOKE_EXPLOIT"
      ? {
          flaggedTargets: live.flaggedTargets,
        }
      : {}),
    ...(tType === "DEAD_MANS_SWITCH"
      ? {
          idleDays: live.idleDays,
        }
      : {}),
  };

  return {
    ...clientRule,
    status: rule?.enabled === false ? RULE_STATUS.PAUSED : clientRule.status,
    trigger: {
      ...clientRule.trigger,
      params: updatedParams,
    },
    settlement: {
      ...(clientRule.settlement || {}),
      maxSlippageBps,
    },
    sessionPolicy: {
      ...clientRule.sessionPolicy,
      maxGasGwei: live.maxGasGwei,
    },
  };
}

export function normalizeCardState(
  statusJson,
  ruleJson,
  fetchError = null,
  clientRule = DEFAULT_TEST_RULE_PRESETS.PRICE_DROP_PCT,
  nowMs = Date.now()
) {
  const rule = ruleJson?.rule ?? statusJson?.rule ?? {};
  const runnerState = statusJson?.runnerState ?? {};
  const lastExec = statusJson?.lastExecution ?? runnerState?.lastExecution ?? {};
  const lastDecision = statusJson?.lastDecision ?? runnerState?.lastDecision ?? {};

  const maxSlippageBps = extractSlippageBps(statusJson, ruleJson, clientRule);
  const quoteBounds = extractQuoteBounds(statusJson, ruleJson, maxSlippageBps);

  const maxAllocRaw =
    rule?.caps?.maxAllocationWei ?? statusJson?.maxAllocationWei ?? null;

  const activeRule = buildActiveClientRule(statusJson, ruleJson, clientRule);
  const live = extractLiveTelemetry(statusJson, ruleJson, clientRule);
  const ruleEval = evaluateRule(activeRule, { gasGwei: live.gasGwei }, nowMs);

  return {
    connection: {
      healthy: !fetchError && Boolean(statusJson || ruleJson),
      lastTick: runnerState?.lastTick ?? statusJson?.lastTick ?? null,
      error: fetchError,
    },
    controls: {
      ruleId: activeRule.id,
      enabled: Boolean(rule?.enabled ?? true),
      killed: Boolean(ruleJson?.runnerState?.killed ?? rule?.killed ?? statusJson?.runnerState?.killed),
      dryRun: Boolean(statusJson?.dryRun ?? rule?.dryRun ?? true),
      maxSlippageBps,
    },
    caps: {
      maxAllocationWei: maxAllocRaw != null ? String(maxAllocRaw) : null,
      maxAllocationFormatted: formatUnits6(maxAllocRaw, 18, 6) ?? "0.000000",
      executionsToday: Number(runnerState?.executionsToday ?? statusJson?.executionsToday ?? 0),
      lastExecutionUnix: Number(runnerState?.lastExecutionUnix ?? statusJson?.lastExecutionUnix ?? 0),
    },
    quote: {
      amountInRaw: quoteBounds.amountInRaw,
      amountInFormatted: formatUnits6(quoteBounds.amountInRaw, 18, 6) ?? "0.000250",
      expectedOutRaw: quoteBounds.expectedOutRaw,
      expectedOutFormatted:
        quoteBounds.expectedOutRaw != null
          ? formatUnits6(quoteBounds.expectedOutRaw, 6, 6)
          : "Awaiting quoter",
      amountOutMinimumRaw: quoteBounds.amountOutMinimumRaw,
      amountOutMinimumFormatted:
        quoteBounds.amountOutMinimumRaw != null
          ? formatUnits6(quoteBounds.amountOutMinimumRaw, 6, 6)
          : "Awaiting quoter",
    },
    lastActivity: {
      decisionAction: lastDecision?.action ?? "skip",
      decisionReason: lastDecision?.reason ?? "idle",
      executionMode: lastExec?.mode ?? "dry_run",
      txHash: lastExec?.txHash ?? null,
    },
    perpSim: statusJson?.perpSim ?? null,
    ruleEval,
    activeRuleName: activeRule.name,
    activeTriggerType: activeRule.trigger.type,
    _activeRule: activeRule,
    _gasGwei: live.gasGwei,
    _amountInRaw: quoteBounds.amountInRaw,
    _expectedOutRaw: quoteBounds.expectedOutRaw,
    _amountOutMinimumRaw: quoteBounds.amountOutMinimumRaw,
  };
}
