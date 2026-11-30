import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { StatusBar } from "expo-status-bar";
import ControllerScreen from "./src/screens/ControllerScreen";
import { CNTRL_COLORS, CNTRL_SPACING } from "./src/theme/cntrlTheme";
import { RULE_STATUS, createRule } from "./src/engine/ruleSchema";
import { evaluateRule } from "./src/engine/ruleEvaluator";
import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_MODES,
  buildPermissionRequest,
  getSessionTimeRemainingSec,
  isSessionExpired,
  renewSessionPermission,
  requestScopedSession,
  revokeSessionPermission,
  validateSessionPermission,
} from "./src/session/sessionKeyClient";
import {
  DEFAULT_TESTNET_CHAIN_ID,
  DEFAULT_TESTNET_RPC_URL,
  createTestnetEip1193Provider,
} from "./src/session/testnetRpcProvider";
import {
  clearPersistedState,
  loadPersistedState,
  savePersistedState,
} from "./src/session/storagePersistence";
import {
  computeAmountOutMinimumWei,
  evaluateSendCallsPreflight,
} from "./src/session/preflightPolicyGuard";
import { sendCallsViaProvider, detectWalletCapabilities, resolveExecutionTier } from "./src/session/reownProviderBridge";
import { executeSwapPlan } from "./src/adapters/swapExecutionAdapter";
import { buildActionCalls } from "./src/adapters/calldataEncoder";

const STATUS_URL = process.env.EXPO_PUBLIC_STATUS_URL || "http://127.0.0.1:8787/status";
const RULE_URL = process.env.EXPO_PUBLIC_RULE_URL || "http://127.0.0.1:8788/rule";
const DESK_TOKEN = process.env.EXPO_PUBLIC_DESK_TOKEN || "";
const TESTNET_RPC_URL = process.env.EXPO_PUBLIC_TESTNET_RPC_URL || DEFAULT_TESTNET_RPC_URL;
const TESTNET_CHAIN_ID = Number(process.env.EXPO_PUBLIC_TESTNET_CHAIN_ID || DEFAULT_TESTNET_CHAIN_ID);
const TESTNET_ACCOUNT = process.env.EXPO_PUBLIC_TESTNET_ACCOUNT || "";

const SESSION_TTL_PRESETS = {
  "1h": 60 * 60 * 1000,
  "24h": DEFAULT_SESSION_TTL_MS,
  "7d": 7 * 24 * 60 * 60 * 1000,
};
const SESSION_TTL_ORDER = ["1h", "24h", "7d"];

const BASE_TARGETS = ["0x4200000000000000000000000000000000000006"];

const RULE_PRESETS = {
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

const RULE_TYPE_ORDER = [
  "PRICE_DROP_PCT",
  "GAS_CEILING",
  "TRAILING_STOP",
  "AUTO_REVOKE_EXPLOIT",
  "DEAD_MANS_SWITCH",
];

function toNumberOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toHexChainId(chainId) {
  return `0x${Number(chainId || TESTNET_CHAIN_ID).toString(16)}`;
}

function toHexWei(weiStr) {
  const val = BigInt(weiStr || "0");
  return `0x${val.toString(16)}`;
}

function createSendCallsExecutor(provider, encodedCalls = null, permissionsContext = null) {
  if (!provider || typeof provider.request !== "function") {
    return null;
  }

  return async function sendCallsExecutor(executionPayload) {
    const callsToSend =
      Array.isArray(encodedCalls) && encodedCalls.length > 0
        ? encodedCalls.map((c) => ({
            to: c.to,
            valueWei: c.valueWei ?? "0",
            data: c.data,
          }))
        : [
            {
              to: executionPayload.targetContract,
              valueWei: executionPayload.amountWei ?? "0",
              data: executionPayload.calldata,
            },
          ];

    const sent = await sendCallsViaProvider(provider, {
      account: executionPayload.account,
      chainId: executionPayload.chainId ?? TESTNET_CHAIN_ID,
      calls: callsToSend,
      permissionsContext,
      atomicRequired: true,
    });

    return {
      txHash: sent.bundleId,
      callsStatus: sent.callsStatus,
      rawResponse: sent.rawResponse,
    };
  };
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

function normalizeCardState(
  statusJson,
  ruleJson,
  fetchError = null,
  clientRule = RULE_PRESETS.PRICE_DROP_PCT,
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

export default function App() {
  const [selectedRuleType, setSelectedRuleType] = useState("PRICE_DROP_PCT");
  const activePreset = RULE_PRESETS[selectedRuleType] ?? RULE_PRESETS.PRICE_DROP_PCT;

  const [selectedTtlKey, setSelectedTtlKey] = useState("24h");
  const activeTtlMs = SESSION_TTL_PRESETS[selectedTtlKey] ?? DEFAULT_SESSION_TTL_MS;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [telemetry, setTelemetry] = useState({ statusJson: null, ruleJson: null, fetchError: null });
  const [refreshing, setRefreshing] = useState(false);
  const [planOutcome, setPlanOutcome] = useState(null);
  const [liveDispatch, setLiveDispatch] = useState(false);
  const [pendingLiveDispatch, setPendingLiveDispatch] = useState(null);

  const [walletAddress, setWalletAddress] = useState(TESTNET_ACCOUNT || null);
  const [walletProvider, setWalletProvider] = useState(null);
  const [sessionState, setSessionState] = useState(() =>
    buildPermissionRequest({
      account: TESTNET_ACCOUNT || null,
      chainId: activePreset.chainId,
      rule: activePreset,
      mode: SESSION_MODES.ERC_7715_PERMISSIONS,
      ttlMs: activeTtlMs,
    })
  );

  const hydratedRef = useRef(false);
  const skipNextSaveRef = useRef(false);

  const handleCancelLiveDispatch = useCallback(() => {
    setPendingLiveDispatch(null);
  }, []);

  const handleConfirmLiveDispatch = useCallback(async () => {
    if (!pendingLiveDispatch) return;
    const draft = pendingLiveDispatch;
    setPendingLiveDispatch(null);
    const confirmNowMs = Date.now();
    setNowMs(confirmNowMs);

    const executorFn = createSendCallsExecutor(
      walletProvider,
      draft.encodedCalls,
      draft.snapshotSession?.permissionsContext ?? null
    );

    if (!executorFn) {
      setPlanOutcome({
        executed: false,
        mode: "live_sendCalls",
        preflight: {
          allowed: false,
          stage: "provider",
          reason: "wallet_provider_disconnected",
        },
        txHash: null,
      });
      return;
    }

    try {
      const outcome = await executeSwapPlan({
        rule: draft.snapshotRule,
        marketContext: { gasGwei: draft.gasGwei },
        session: draft.snapshotSession,
        plan: {
          actionType: draft.actionType,
          amountWei: draft.amountWei,
          targetContract: draft.primaryCall.to,
          calldata: draft.primaryCall.data,
          expectedOutWei: draft.expectedOutWei,
          amountOutMinimumWei: draft.amountOutMinimumWei,
        },
        executorFn,
        dryRun: false,
        nowMs: confirmNowMs,
      });

      setPlanOutcome({
        ...outcome,
        encodedCalls: draft.encodedCalls,
        amountOutMinimumWei: draft.amountOutMinimumWei,
        liveRequested: true,
        providerReady: true,
      });
    } catch (err) {
      setPlanOutcome({
        executed: false,
        mode: "error",
        preflight: {
          allowed: false,
          stage: "live_dispatch",
          reason: err?.message || "live_sendCalls_failed",
        },
        txHash: null,
      });
    }
  }, [pendingLiveDispatch, walletProvider]);

  useEffect(() => {
    const tickTimer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(tickTimer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await loadPersistedState();
      if (cancelled) return;
      if (saved?.selectedRuleType && RULE_PRESETS[saved.selectedRuleType]) {
        setSelectedRuleType(saved.selectedRuleType);
      }
      if (saved?.selectedTtlKey && SESSION_TTL_PRESETS[saved.selectedTtlKey]) {
        setSelectedTtlKey(saved.selectedTtlKey);
      }
      if (saved?.walletAddress) {
        setWalletAddress(saved.walletAddress);
      }
      if (saved?.sessionState) {
        setSessionState((prev) => ({
          ...prev,
          ...saved.sessionState,
        }));
      }
      setNowMs(Date.now());
      hydratedRef.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    savePersistedState({
      selectedRuleType,
      selectedTtlKey,
      walletAddress,
      sessionState,
    }).catch(() => {});
  }, [selectedRuleType, selectedTtlKey, walletAddress, sessionState]);

  const cardState = useMemo(
    () =>
      normalizeCardState(
        telemetry.statusJson,
        telemetry.ruleJson,
        telemetry.fetchError,
        activePreset,
        nowMs
      ),
    [telemetry, activePreset, nowMs]
  );

  const sessionValidation = useMemo(() => {
    const check = validateSessionPermission(sessionState, nowMs);
    return {
      ...check,
      expired: isSessionExpired(sessionState, nowMs),
      remainingSec: getSessionTimeRemainingSec(sessionState, nowMs),
    };
  }, [sessionState, nowMs]);

  const handleSelectRuleType = useCallback((nextType) => {
    if (!RULE_PRESETS[nextType]) return;
    setSelectedRuleType(nextType);
    setPendingLiveDispatch(null);
    setPlanOutcome(null);
  }, []);

  const handleSelectTtlKey = useCallback((nextTtlKey) => {
    if (!SESSION_TTL_PRESETS[nextTtlKey]) return;
    setSelectedTtlKey(nextTtlKey);
  }, []);

  const handleResetPersistedState = useCallback(async () => {
    await clearPersistedState();
    skipNextSaveRef.current = true;
    const now = Date.now();
    const defaultRule = RULE_PRESETS.PRICE_DROP_PCT;
    const defaultTtlMs = SESSION_TTL_PRESETS["24h"];
    const defaultAcct = TESTNET_ACCOUNT || null;

    setSelectedRuleType("PRICE_DROP_PCT");
    setSelectedTtlKey("24h");
    setWalletAddress(defaultAcct);
    setWalletProvider(null);
    setLiveDispatch(false);
    setPendingLiveDispatch(null);
    setPlanOutcome(null);
    setNowMs(now);
    setSessionState(
      buildPermissionRequest({
        account: defaultAcct,
        chainId: defaultRule.chainId,
        rule: defaultRule,
        mode: SESSION_MODES.ERC_7715_PERMISSIONS,
        ttlMs: defaultTtlMs,
        nowMs: now,
      })
    );
  }, []);

  const loadCardState = useCallback(async () => {
    setRefreshing(true);
    const headers = DESK_TOKEN
      ? { Authorization: `Bearer ${DESK_TOKEN}`, "x-desk-token": DESK_TOKEN }
      : {};

    try {
      const [statusRes, ruleRes] = await Promise.all([
        fetch(STATUS_URL, { headers }),
        fetch(RULE_URL, { headers }),
      ]);

      if (!statusRes.ok || !ruleRes.ok) {
        throw new Error(`HTTP ${statusRes.status}/${ruleRes.status}`);
      }

      const [statusJson, ruleJson] = await Promise.all([
        statusRes.json(),
        ruleRes.json(),
      ]);

      setTelemetry({ statusJson, ruleJson, fetchError: null });
    } catch (err) {
      setTelemetry((prev) => ({
        statusJson: prev.statusJson,
        ruleJson: prev.ruleJson,
        fetchError: err?.message || "fetch_failed",
      }));
    } finally {
      setRefreshing(false);
    }
  }, []);

  const handleRequestSession = useCallback(
    async (overrideAccount = null, overrideProvider = null) => {
      const currentRule = cardState?._activeRule ?? activePreset;
      const now = Date.now();
      const targetProvider =
        overrideProvider ??
        walletProvider ??
        createTestnetEip1193Provider({
          rpcUrl: TESTNET_RPC_URL,
          chainId: currentRule.chainId,
          account: overrideAccount ?? walletAddress,
        });

      const accounts = await targetProvider.request({ method: "eth_accounts" });
      const targetAccount = overrideAccount ?? walletAddress ?? accounts?.[0] ?? null;

      const ruleWithSelectedExpiry = {
        ...currentRule,
        sessionPolicy: {
          ...(currentRule.sessionPolicy || {}),
          expiresAt: new Date(now + activeTtlMs).toISOString(),
        },
      };

      if (!targetAccount) {
        const draft = buildPermissionRequest({
          account: null,
          chainId: currentRule.chainId,
          rule: ruleWithSelectedExpiry,
          mode: SESSION_MODES.ERC_7715_PERMISSIONS,
          ttlMs: activeTtlMs,
          nowMs: now,
        });
        setSessionState({
          ...draft,
          status: "awaiting_wallet",
          lastError: "Set EXPO_PUBLIC_TESTNET_ACCOUNT or connect a wallet provider first",
        });
        return null;
      }

      try {
        const grantedOrDraft = await requestScopedSession({
          provider: targetProvider,
          account: targetAccount,
          chainId: currentRule.chainId,
          rule: ruleWithSelectedExpiry,
          mode: SESSION_MODES.ERC_7715_PERMISSIONS,
          ttlMs: activeTtlMs,
          nowMs: now,
        });
        setWalletAddress(targetAccount);
        setWalletProvider(targetProvider);
        setSessionState(grantedOrDraft);
        setNowMs(now);
        return grantedOrDraft;
      } catch (err) {
        setSessionState((prev) => ({
          ...prev,
          account: targetAccount,
          status: "error",
          lastError: err?.message || "session_request_failed",
        }));
        return null;
      }
    },
    [cardState, activePreset, activeTtlMs, walletAddress, walletProvider]
  );

  const handleRevokeSession = useCallback(async () => {
    const next = await revokeSessionPermission(sessionState, {
      provider: walletProvider,
    });
    setSessionState(next);
    return next;
  }, [sessionState, walletProvider]);

  const handleRenewSession = useCallback(async () => {
    const currentRule = cardState?._activeRule ?? activePreset;
    const now = Date.now();
    const effectiveAccount = sessionState?.account ?? walletAddress ?? null;
    const targetProvider =
      walletProvider ??
      (effectiveAccount
        ? createTestnetEip1193Provider({
            rpcUrl: TESTNET_RPC_URL,
            chainId: currentRule.chainId,
            account: effectiveAccount,
          })
        : null);

    try {
      const renewed = await renewSessionPermission(
        { ...sessionState, account: effectiveAccount },
        {
          provider: targetProvider,
          rule: currentRule,
          ttlMs: activeTtlMs,
          nowMs: now,
        }
      );
      if (targetProvider && !walletProvider) {
        setWalletProvider(targetProvider);
      }
      setSessionState(renewed);
      setNowMs(now);
      setPlanOutcome(null);
      return renewed;
    } catch (err) {
      setSessionState((prev) => ({
        ...prev,
        status: "error",
        lastError: err?.message || "session_renew_failed",
      }));
      return null;
    }
  }, [cardState, activePreset, activeTtlMs, sessionState, walletAddress, walletProvider]);

  const bindConnectedWallet = useCallback(
    async (address, provider) => {
      const nextProvider =
        provider ??
        createTestnetEip1193Provider({
          rpcUrl: TESTNET_RPC_URL,
          chainId: TESTNET_CHAIN_ID,
          account: address || null,
        });
      setWalletAddress(address || null);
      setWalletProvider(nextProvider);
      if (address) {
        await handleRequestSession(address, nextProvider);
      }
    },
    [handleRequestSession]
  );

  const handleRunSwapPlan = useCallback(async () => {
    const currentRule = cardState?._activeRule ?? activePreset;
    const fallbackTarget = currentRule?.sessionPolicy?.allowedTargets?.[0] ?? null;
    const amountWei = cardState?._amountInRaw ?? "250000000";
    const actionType = currentRule?.action?.type ?? "SWAP";
    const currentNowMs = Date.now();
    setNowMs(currentNowMs);

    const maxSlippageBps = Number(cardState?.controls?.maxSlippageBps ?? 100);
    const expectedOutWei = cardState?._expectedOutRaw ?? null;
    const amountOutMinimumWei =
      cardState?._amountOutMinimumRaw ??
      (expectedOutWei != null
        ? computeAmountOutMinimumWei(expectedOutWei, maxSlippageBps)
        : null);

    try {
      const encodedCalls = buildActionCalls({
        actionType,
        plan: {
          amountWei,
          targetContract: fallbackTarget,
          expectedOutWei,
          amountOutMinimumWei,
        },
        fallbackTarget,
      });

      const primaryCall = encodedCalls[0];
      const executorFn = createSendCallsExecutor(walletProvider, encodedCalls, sessionState?.permissionsContext ?? null);
      const shouldRunLive = Boolean(liveDispatch && executorFn);

      const preflight = evaluateSendCallsPreflight({
        rule: currentRule,
        session: sessionState,
        calls: encodedCalls,
        expectedOutWei,
        amountOutMinimumWei,
        nowMs: currentNowMs,
      });

      if (!preflight.allowed) {
        setPlanOutcome({
          executed: false,
          mode: shouldRunLive ? "live_sendCalls" : "dry_run",
          preflight,
          txHash: null,
          encodedCalls,
          amountOutMinimumWei,
          liveRequested: liveDispatch,
          providerReady: Boolean(executorFn),
        });
        return;
      }

      if (shouldRunLive) {
        setPendingLiveDispatch({
          ruleName: currentRule.name,
          actionType,
          chainId: currentRule.chainId,
          targetContract: primaryCall.to,
          amountWei,
          amountInFormatted: cardState?.quote?.amountInFormatted ?? formatUnits6(amountWei, 18, 6),
          expectedOutWei,
          expectedOutFormatted: cardState?.quote?.expectedOutFormatted ?? "N/A",
          amountOutMinimumWei,
          amountOutMinimumFormatted: cardState?.quote?.amountOutMinimumFormatted ?? "N/A",
          maxSlippageBps,
          gasGwei: cardState?._gasGwei ?? 4.5,
          isLocalFallback: sessionState?.status === "wallet_connected_local_policy",
          encodedCalls,
          primaryCall,
          snapshotRule: currentRule,
          snapshotSession: sessionState,
          createdAtMs: currentNowMs,
        });
        return;
      }

      const outcome = await executeSwapPlan({
        rule: currentRule,
        marketContext: { gasGwei: cardState?._gasGwei ?? 4.5 },
        session: sessionState,
        plan: {
          actionType,
          amountWei,
          targetContract: primaryCall.to,
          calldata: primaryCall.data,
          expectedOutWei,
          amountOutMinimumWei,
        },
        executorFn,
        dryRun: true,
        nowMs: currentNowMs,
      });

      setPlanOutcome({
        ...outcome,
        encodedCalls,
        amountOutMinimumWei,
        liveRequested: liveDispatch,
        providerReady: Boolean(executorFn),
      });
    } catch (err) {
      setPlanOutcome({
        executed: false,
        mode: "error",
        preflight: {
          allowed: false,
          stage: "calldata_encoding",
          reason: err?.message || "calldata_encoding_failed",
        },
        txHash: null,
      });
    }
  }, [cardState, activePreset, walletProvider, sessionState, liveDispatch]);

  useEffect(() => {
    loadCardState();
    const timer = setInterval(loadCardState, 2000);
    return () => clearInterval(timer);
  }, [loadCardState]);

  const enrichedCardState = useMemo(
    () => ({
      ...cardState,
      ruleTypes: RULE_TYPE_ORDER,
      selectedRuleType,
      ttlOptions: SESSION_TTL_ORDER,
      selectedTtlKey,
      sessionState,
      sessionValidation,
      planOutcome,
      liveDispatch,
      pendingLiveDispatch,
    }),
    [cardState, selectedRuleType, selectedTtlKey, sessionState, sessionValidation, planOutcome, liveDispatch, pendingLiveDispatch]
  );

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <ControllerScreen
        cardState={enrichedCardState}
        onSelectRuleType={handleSelectRuleType}
        onSelectTtlKey={handleSelectTtlKey}
        onResetState={handleResetPersistedState}
        onRefresh={loadCardState}
        onRequestSession={() => handleRequestSession()}
        onRenewSession={handleRenewSession}
        onRevokeSession={handleRevokeSession}
        onToggleLiveDispatch={() => {
          setPendingLiveDispatch(null);
          setLiveDispatch((prev) => !prev);
        }}
        onRunSwapPlan={handleRunSwapPlan}
        onConfirmLiveDispatch={handleConfirmLiveDispatch}
        onCancelLiveDispatch={handleCancelLiveDispatch}
        onBindWallet={bindConnectedWallet}
      />
      <View style={styles.bar}>
        <Text style={styles.metaText} numberOfLines={1}>
          {cardState.connection.error
            ? `ERR: ${cardState.connection.error}`
            : `TICK: ${cardState.connection.lastTick || "pending"}`}
        </Text>
        <TouchableOpacity
          style={[styles.refreshBtn, refreshing && styles.refreshBtnDisabled]}
          onPress={loadCardState}
          disabled={refreshing}
        >
          <Text style={styles.refreshText}>{refreshing ? "SYNCING" : "REFRESH"}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: CNTRL_COLORS.bg,
  },
  bar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: CNTRL_SPACING.md,
    paddingVertical: CNTRL_SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: CNTRL_COLORS.border,
    backgroundColor: CNTRL_COLORS.surface,
    gap: CNTRL_SPACING.sm,
  },
  metaText: {
    flex: 1,
    color: CNTRL_COLORS.textSecondary,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  refreshBtn: {
    backgroundColor: CNTRL_COLORS.blue,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  refreshBtnDisabled: {
    opacity: 0.6,
  },
  refreshText: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
});
