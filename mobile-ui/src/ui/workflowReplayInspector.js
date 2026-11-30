import { createHash } from "node:crypto";
import { buildTradingScreenModel } from "./tradingScreenState.js";

const GENESIS_HASH = "GENESIS";
const TERMINAL_STATUSES = new Set(["COMPLETED", "SETTLED", "CANCELLED", "EXPIRED"]);
const ACTIVE_STATUSES = new Set(["RUNNING", "IN_FLIGHT_BRIDGE", "PENDING_BRIDGE", "ACTIVE"]);

function canonicalizeWorkflowItems(items = []) {
  const list = Array.isArray(items) ? items : [];
  return list.map((item) => ({
    runId: String(item?.runId ?? ""),
    status: String(item?.status ?? ""),
    badge: String(item?.badge ?? ""),
    legLabel: String(item?.legLabel ?? ""),
    detail: String(item?.detail ?? ""),
    txHash: item?.txHash ? String(item.txHash) : null,
    isActive: Boolean(item?.isActive),
    needsAttention: Boolean(item?.needsAttention),
    reasons: Array.isArray(item?.reasons) ? item.reasons.map(String) : [],
  }));
}

function extractWorkflowItemsFromFrame(frame) {
  if (!frame || typeof frame !== "object") return [];
  const rawItems = frame.screenModel?.workflowItems ?? frame.workflowItems ?? [];
  return canonicalizeWorkflowItems(rawItems);
}

export function computeFrameHash({
  tickIndex,
  recordedAt,
  source,
  prevHash,
  workflowItems,
  deltas,
}) {
  const payload = JSON.stringify({
    tickIndex,
    recordedAt,
    source,
    prevHash: prevHash ?? GENESIS_HASH,
    workflowItems: canonicalizeWorkflowItems(workflowItems),
    deltas: Array.isArray(deltas) ? deltas.map(String) : [],
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function verifyHashChain(frames = []) {
  const list = Array.isArray(frames) ? frames : [];
  if (list.length === 0) {
    return {
      ok: true,
      checkedCount: 0,
      brokenAtTick: null,
      reason: null,
    };
  }

  let expectedPrevHash = GENESIS_HASH;
  for (let i = 0; i < list.length; i += 1) {
    const frame = list[i];
    const expectedTick = i + 1;

    if (!frame || typeof frame !== "object") {
      return {
        ok: false,
        checkedCount: i,
        brokenAtTick: expectedTick,
        reason: "INVALID_FRAME_OBJECT",
      };
    }

    if (frame.tickIndex !== expectedTick) {
      return {
        ok: false,
        checkedCount: i,
        brokenAtTick: frame.tickIndex ?? expectedTick,
        reason: `NON_SEQUENTIAL_TICK (expected ${expectedTick}, got ${frame.tickIndex})`,
      };
    }

    const actualPrev = frame.prevHash ?? GENESIS_HASH;
    if (actualPrev !== expectedPrevHash) {
      return {
        ok: false,
        checkedCount: i,
        brokenAtTick: frame.tickIndex,
        reason: "PREV_HASH_MISMATCH",
      };
    }

    const items = extractWorkflowItemsFromFrame(frame);
    const expectedHash = computeFrameHash({
      tickIndex: frame.tickIndex,
      recordedAt: frame.recordedAt,
      source: frame.source ?? "tick",
      prevHash: actualPrev,
      workflowItems: items,
      deltas: frame.deltas ?? [],
    });

    if (frame.frameHash !== expectedHash) {
      return {
        ok: false,
        checkedCount: i,
        brokenAtTick: frame.tickIndex,
        reason: "FRAME_HASH_MISMATCH",
      };
    }

    expectedPrevHash = frame.frameHash;
  }

  return {
    ok: true,
    checkedCount: list.length,
    brokenAtTick: null,
    reason: null,
  };
}

export function checkStateInvariants(frames = []) {
  const list = Array.isArray(frames) ? frames : [];
  const violations = [];
  const seenTicks = new Set();
  const lastStatusByRunId = new Map();

  for (let i = 0; i < list.length; i += 1) {
    const frame = list[i];
    const tickIndex = frame?.tickIndex ?? i + 1;

    if (seenTicks.has(tickIndex)) {
      violations.push({
        tickIndex,
        code: "DUPLICATE_TICK_INDEX",
        runId: null,
        message: `Duplicate tickIndex ${tickIndex} encountered`,
      });
    }
    seenTicks.add(tickIndex);

    if (i > 0 && typeof list[i - 1]?.tickIndex === "number" && tickIndex <= list[i - 1].tickIndex) {
      violations.push({
        tickIndex,
        code: "NON_MONOTONIC_TICK",
        runId: null,
        message: `Tick ${tickIndex} did not advance past ${list[i - 1].tickIndex}`,
      });
    }

    const model = frame?.screenModel && typeof frame.screenModel === "object" ? frame.screenModel : {};
    const items = extractWorkflowItemsFromFrame(frame);

    const computedActive = items.filter((item) => item.isActive).length;
    const computedAttention = items.filter((item) => item.needsAttention).length;

    if (typeof model.activeWorkflowCount === "number" && model.activeWorkflowCount !== computedActive) {
      violations.push({
        tickIndex,
        code: "ACTIVE_COUNT_MISMATCH",
        runId: null,
        message: `activeWorkflowCount (${model.activeWorkflowCount}) does not match active items (${computedActive})`,
      });
    }

    if (
      typeof model.attentionWorkflowCount === "number" &&
      model.attentionWorkflowCount !== computedAttention
    ) {
      violations.push({
        tickIndex,
        code: "ATTENTION_COUNT_MISMATCH",
        runId: null,
        message: `attentionWorkflowCount (${model.attentionWorkflowCount}) does not match attention items (${computedAttention})`,
      });
    }

    const seenRunIdsInTick = new Set();
    for (const item of items) {
      if (!item.runId) {
        violations.push({
          tickIndex,
          code: "MISSING_RUN_ID",
          runId: null,
          message: "Workflow item missing runId",
        });
        continue;
      }

      if (seenRunIdsInTick.has(item.runId)) {
        violations.push({
          tickIndex,
          code: "DUPLICATE_RUN_IN_TICK",
          runId: item.runId,
          message: `Duplicate runId ${item.runId} within tick ${tickIndex}`,
        });
      }
      seenRunIdsInTick.add(item.runId);

      const prevStatus = lastStatusByRunId.get(item.runId);
      if (
        prevStatus &&
        TERMINAL_STATUSES.has(prevStatus) &&
        ACTIVE_STATUSES.has(item.status)
      ) {
        violations.push({
          tickIndex,
          code: "TERMINAL_TO_ACTIVE_REGRESSION",
          runId: item.runId,
          message: `Run ${item.runId} moved from terminal ${prevStatus} back to active ${item.status}`,
        });
      }

      if (item.status) {
        lastStatusByRunId.set(item.runId, item.status);
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedTicks: list.length,
    violations,
  };
}

function computeRunDeltas(prevItems = [], nextItems = []) {
  const prevById = new Map(
    (Array.isArray(prevItems) ? prevItems : []).map((item) => [item.runId, item])
  );
  const changes = [];

  for (const next of Array.isArray(nextItems) ? nextItems : []) {
    const prev = prevById.get(next.runId);
    if (!prev) {
      changes.push(`+${next.runId} [${next.badge}] ${next.legLabel}`);
      continue;
    }
    const diffs = [];
    if (prev.status !== next.status) {
      diffs.push(`${prev.status}->${next.status}`);
    }
    if (prev.legLabel !== next.legLabel) {
      diffs.push(`${prev.legLabel}->${next.legLabel}`);
    }
    const prevReasons = (prev.reasons || []).join(",");
    const nextReasons = (next.reasons || []).join(",");
    if (prevReasons !== nextReasons && nextReasons) {
      diffs.push(`reason:${nextReasons}`);
    }
    if (next.txHash && next.txHash !== prev.txHash) {
      diffs.push(`tx:${String(next.txHash).slice(0, 10)}`);
    }
    if (diffs.length > 0) {
      changes.push(`~${next.runId} (${diffs.join("; ")})`);
    }
  }

  return changes;
}

export function simulateCounterfactualReplay(frames = [], policy = {}, options = {}) {
  const sourceFrames = Array.isArray(frames) ? frames : [];
  const maxActiveWorkflows =
    typeof policy.maxActiveWorkflows === "number" && policy.maxActiveWorkflows >= 0
      ? Math.trunc(policy.maxActiveWorkflows)
      : Infinity;
  const blockWhenAttentionRequired = Boolean(policy.blockWhenAttentionRequired);
  const pauseBridgeStallTicks =
    typeof policy.pauseBridgeStallTicks === "number" && policy.pauseBridgeStallTicks > 0
      ? Math.trunc(policy.pauseBridgeStallTicks)
      : Infinity;
  const forceFallbackOnReasons = new Set(
    Array.isArray(policy.forceFallbackOnReasons) ? policy.forceFallbackOnReasons.map(String) : []
  );
  const disallowedStatuses = new Set(
    Array.isArray(policy.disallowedStatuses) ? policy.disallowedStatuses.map(String) : []
  );
  const targetStatus = String(policy.overrideStatus || "PAUSED_GUARDRAIL");
  const targetBadge = String(policy.overrideBadge || "GUARDRAIL");

  const inspector = createWorkflowReplayInspector({
    themeId: options.themeId || "crtGreen",
  });
  const bridgeStreakByRun = new Map();
  const interventions = [];

  for (const frame of sourceFrames) {
    const tickIndex = frame?.tickIndex ?? inspector.getHistory().length + 1;
    const baseItems = extractWorkflowItemsFromFrame(frame);
    let activeCountSeen = 0;
    let anyTriggered = false;

    const adjustedItems = baseItems.map((item) => {
      const isBridge =
        item.status === "IN_FLIGHT_BRIDGE" ||
        item.status === "PENDING_BRIDGE" ||
        /BRIDGE/i.test(item.legLabel);
      const nextStreak = isBridge ? (bridgeStreakByRun.get(item.runId) || 0) + 1 : 0;
      bridgeStreakByRun.set(item.runId, nextStreak);

      const triggeredRules = [];
      if (item.isActive) {
        activeCountSeen += 1;
        if (activeCountSeen > maxActiveWorkflows) {
          triggeredRules.push(`MAX_ACTIVE_EXCEEDED(${maxActiveWorkflows})`);
        }
      }
      if (blockWhenAttentionRequired && item.needsAttention) {
        triggeredRules.push("ATTENTION_REQUIRED");
      }
      if (nextStreak > pauseBridgeStallTicks) {
        triggeredRules.push(`BRIDGE_STALL_TICKS(${nextStreak}>${pauseBridgeStallTicks})`);
      }
      if (disallowedStatuses.has(item.status)) {
        triggeredRules.push(`DISALLOWED_STATUS(${item.status})`);
      }
      const matchedReasons = (item.reasons || []).filter((r) => forceFallbackOnReasons.has(r));
      if (matchedReasons.length > 0) {
        triggeredRules.push(`FORCED_REASON(${matchedReasons.join(",")})`);
      }

      if (triggeredRules.length === 0) {
        return {
          ...item,
          reasons: [...(item.reasons || [])],
        };
      }

      anyTriggered = true;
      const combinedReasons = Array.from(new Set([...(item.reasons || []), ...triggeredRules]));
      interventions.push({
        tickIndex,
        runId: item.runId,
        fromStatus: item.status,
        toStatus: targetStatus,
        rules: triggeredRules,
      });

      return {
        ...item,
        status: targetStatus,
        badge: targetBadge,
        isActive: false,
        needsAttention: true,
        reasons: combinedReasons,
      };
    });

    if (!anyTriggered && frame?.screenModel && Array.isArray(frame.screenModel.workflowItems)) {
      inspector.recordTick(
        {
          ...frame.screenModel,
          workflowItems: baseItems,
        },
        {
          recordedAt: frame?.recordedAt ?? tickIndex,
          source: frame?.source || "tick",
        }
      );
    } else {
      inspector.recordTick(
        {
          workflowRuns: adjustedItems.map((item) => ({
            runId: item.runId,
            status: item.status,
            badge: item.badge,
            legLabel: item.legLabel,
            detail: item.detail,
            txHash: item.txHash,
            isActive: item.isActive,
            needsAttention: item.needsAttention,
            reasons: item.reasons,
            activeLegIndex: 0,
            legs: [{ kind: item.legLabel || "STEP" }],
          })),
        },
        {
          recordedAt: frame?.recordedAt ?? tickIndex,
          source: `counterfactual:${frame?.source || "tick"}`,
        }
      );
    }
  }

  const simulatedFrames = inspector.getHistory();
  const divergence = compareReplayHistories(sourceFrames, simulatedFrames);

  return {
    policy: {
      maxActiveWorkflows: Number.isFinite(maxActiveWorkflows) ? maxActiveWorkflows : null,
      blockWhenAttentionRequired,
      pauseBridgeStallTicks: Number.isFinite(pauseBridgeStallTicks)
        ? pauseBridgeStallTicks
        : null,
      forceFallbackOnReasons: Array.from(forceFallbackOnReasons),
      disallowedStatuses: Array.from(disallowedStatuses),
      overrideStatus: targetStatus,
    },
    frames: simulatedFrames,
    interventions,
    divergence,
    integrity: inspector.inspectIntegrity(),
    inspector,
  };
}

export function compareReplayHistories(baselineFrames = [], candidateFrames = []) {
  const left = Array.isArray(baselineFrames) ? baselineFrames : [];
  const right = Array.isArray(candidateFrames) ? candidateFrames : [];
  const maxLen = Math.max(left.length, right.length);
  const tickDiffs = [];
  let firstDivergenceTick = null;

  for (let i = 0; i < maxLen; i += 1) {
    const a = left[i] || null;
    const b = right[i] || null;
    const tickIndex = a?.tickIndex ?? b?.tickIndex ?? i + 1;

    const aItems = extractWorkflowItemsFromFrame(a);
    const bItems = extractWorkflowItemsFromFrame(b);
    const aMap = new Map(aItems.map((item) => [item.runId, item]));
    const bMap = new Map(bItems.map((item) => [item.runId, item]));
    const allRunIds = Array.from(new Set([...aMap.keys(), ...bMap.keys()]));

    const runChanges = [];
    for (const runId of allRunIds) {
      const ra = aMap.get(runId);
      const rb = bMap.get(runId);
      if (!ra && rb) {
        runChanges.push({ runId, kind: "ADDED_IN_CANDIDATE", candidateStatus: rb.status });
      } else if (ra && !rb) {
        runChanges.push({ runId, kind: "REMOVED_IN_CANDIDATE", baselineStatus: ra.status });
      } else if (ra && rb) {
        const reasonsA = (ra.reasons || []).join(",");
        const reasonsB = (rb.reasons || []).join(",");
        if (
          ra.status !== rb.status ||
          ra.legLabel !== rb.legLabel ||
          reasonsA !== reasonsB ||
          ra.isActive !== rb.isActive ||
          ra.needsAttention !== rb.needsAttention
        ) {
          runChanges.push({
            runId,
            kind: "STATE_DIVERGED",
            baselineStatus: ra.status,
            candidateStatus: rb.status,
            baselineLeg: ra.legLabel,
            candidateLeg: rb.legLabel,
            baselineReasons: ra.reasons,
            candidateReasons: rb.reasons,
          });
        }
      }
    }

    const hashMismatch = Boolean(a?.frameHash && b?.frameHash && a.frameHash !== b.frameHash);
    const lengthMismatch = (!a && Boolean(b)) || (Boolean(a) && !b);

    if (runChanges.length > 0 || hashMismatch || lengthMismatch) {
      if (firstDivergenceTick === null) {
        firstDivergenceTick = tickIndex;
      }
      tickDiffs.push({
        tickIndex,
        baselineHash: a?.frameHash ?? null,
        candidateHash: b?.frameHash ?? null,
        hashMismatch,
        lengthMismatch,
        runChanges,
      });
    }
  }

  return {
    identical: tickDiffs.length === 0 && left.length === right.length,
    baselineCount: left.length,
    candidateCount: right.length,
    firstDivergenceTick,
    divergentTickCount: tickDiffs.length,
    tickDiffs,
  };
}

export function renderDivergenceReport(comparison) {
  if (!comparison || typeof comparison !== "object") {
    return "=== DIVERGENCE REPORT // UNAVAILABLE ===";
  }
  if (comparison.identical) {
    return `=== DIVERGENCE REPORT // IDENTICAL (${comparison.baselineCount} TICKS) ===`;
  }
  const lines = [
    `=== DIVERGENCE REPORT // FIRST TICK #${comparison.firstDivergenceTick} (${comparison.divergentTickCount}/${Math.max(comparison.baselineCount, comparison.candidateCount)} TICKS DIFF) ===`,
  ];
  for (const diff of comparison.tickDiffs) {
    const changeSummary = diff.runChanges
      .map((c) =>
        c.kind === "STATE_DIVERGED"
          ? `${c.runId}:${c.baselineStatus}->${c.candidateStatus}`
          : `${c.runId}:${c.kind}`
      )
      .join(", ");
    lines.push(
      `T#${diff.tickIndex} | hashDiff:${diff.hashMismatch ? "YES" : "NO"} | ${changeSummary || "LENGTH_DIFF"}`
    );
  }
  return lines.join("\n");
}

export function createWorkflowReplayInspector({ themeId = "crtGreen" } = {}) {
  let activeThemeId = themeId;
  const frames = [];

  function recordTick(viewState = {}, meta = {}) {
    const tickIndex = frames.length + 1;
    const recordedAt =
      typeof meta.recordedAt === "number" || typeof meta.recordedAt === "string"
        ? meta.recordedAt
        : tickIndex;
    const source = meta.source || "tick";
    const screenModel = buildTradingScreenModel(viewState, activeThemeId);
    const prevFrame = frames[frames.length - 1] || null;
    const prevHash = prevFrame ? prevFrame.frameHash : GENESIS_HASH;
    const deltas = computeRunDeltas(
      prevFrame ? prevFrame.screenModel.workflowItems : [],
      screenModel.workflowItems
    );
    const frameHash = computeFrameHash({
      tickIndex,
      recordedAt,
      source,
      prevHash,
      workflowItems: screenModel.workflowItems,
      deltas,
    });

    const frame = {
      tickIndex,
      recordedAt,
      source,
      themeId: screenModel.retroThemeId,
      prevHash,
      frameHash,
      screenModel,
      retroView: screenModel.retroView,
      deltas,
      hasStateChange: tickIndex === 1 ? screenModel.workflowItems.length > 0 : deltas.length > 0,
    };

    frames.push(frame);
    return frame;
  }

  function getFrameAt(indexOrTick) {
    if (frames.length === 0) return null;
    if (typeof indexOrTick !== "number" || Number.isNaN(indexOrTick)) {
      return frames[frames.length - 1];
    }
    const byTick = frames.find((f) => f.tickIndex === indexOrTick);
    if (byTick) return byTick;
    const clampedIdx = Math.min(Math.max(Math.trunc(indexOrTick), 0), frames.length - 1);
    return frames[clampedIdx];
  }

  function stepReplay(startTick = 1, steps = 1) {
    if (frames.length === 0) return null;
    const current = getFrameAt(startTick);
    const currentIdx = frames.findIndex((f) => f.tickIndex === current.tickIndex);
    const targetIdx = Math.min(
      Math.max(currentIdx + Math.trunc(steps || 0), 0),
      frames.length - 1
    );
    return frames[targetIdx];
  }

  function setReplayTheme(nextThemeId) {
    activeThemeId = nextThemeId;
    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i];
      const rebuiltModel = buildTradingScreenModel(f.screenModel, activeThemeId);
      frames[i] = {
        ...f,
        themeId: rebuiltModel.retroThemeId,
        screenModel: rebuiltModel,
        retroView: rebuiltModel.retroView,
      };
    }
    return frames;
  }

  function verifyChain() {
    return verifyHashChain(frames);
  }

  function checkInvariants() {
    return checkStateInvariants(frames);
  }

  function inspectIntegrity() {
    const chain = verifyHashChain(frames);
    const invariants = checkStateInvariants(frames);
    return {
      ok: chain.ok && invariants.ok,
      chain,
      invariants,
    };
  }

  function simulateCounterfactual(policy = {}, options = {}) {
    return simulateCounterfactualReplay(frames, policy, {
      themeId: options.themeId || activeThemeId,
    });
  }

  function diffAgainst(otherFramesOrInspector) {
    const otherFrames = Array.isArray(otherFramesOrInspector)
      ? otherFramesOrInspector
      : typeof otherFramesOrInspector?.getHistory === "function"
        ? otherFramesOrInspector.getHistory()
        : [];
    return compareReplayHistories(frames, otherFrames);
  }

  function renderInspectorDump(tickIndex) {
    const frame = getFrameAt(tickIndex);
    if (!frame) {
      return "=== FLIGHT RECORDER // EMPTY (0 TICKS) ===";
    }
    const chain = verifyHashChain(frames);
    const invariants = checkStateInvariants(frames);
    const deltaLine =
      frame.deltas.length > 0
        ? `DELTA: ${frame.deltas.join(" | ")}`
        : "DELTA: NO_STATE_TRANSITION";
    const integrityLine = `CHAIN:${chain.ok ? "OK" : `FAIL(${chain.reason})`} | INVARIANTS:${
      invariants.ok ? "OK" : `VIOLATIONS(${invariants.violations.length})`
    }`;
    const terminalText = frame.retroView?.terminalText ?? "";
    return [
      `=== FLIGHT RECORDER // TICK #${frame.tickIndex}/${frames.length} @ ${frame.recordedAt} ===`,
      integrityLine,
      deltaLine,
      terminalText,
    ].join("\n");
  }

  function getHistory() {
    return frames.slice();
  }

  function clear() {
    frames.length = 0;
  }

  return {
    recordTick,
    getFrameAt,
    stepReplay,
    setReplayTheme,
    verifyChain,
    checkInvariants,
    inspectIntegrity,
    simulateCounterfactual,
    diffAgainst,
    renderInspectorDump,
    getHistory,
    clear,
  };
}
