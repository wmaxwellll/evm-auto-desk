import { buildTradingScreenModel } from "./tradingScreenState.js";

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

export function createWorkflowReplayInspector({ themeId = "crtGreen" } = {}) {
  let activeThemeId = themeId;
  const frames = [];

  function recordTick(viewState = {}, meta = {}) {
    const tickIndex = frames.length + 1;
    const recordedAt =
      typeof meta.recordedAt === "number" || typeof meta.recordedAt === "string"
        ? meta.recordedAt
        : tickIndex;
    const screenModel = buildTradingScreenModel(viewState, activeThemeId);
    const prevFrame = frames[frames.length - 1] || null;
    const deltas = computeRunDeltas(
      prevFrame ? prevFrame.screenModel.workflowItems : [],
      screenModel.workflowItems
    );

    const frame = {
      tickIndex,
      recordedAt,
      source: meta.source || "tick",
      themeId: screenModel.retroThemeId,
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

  function renderInspectorDump(tickIndex) {
    const frame = getFrameAt(tickIndex);
    if (!frame) {
      return "=== FLIGHT RECORDER // EMPTY (0 TICKS) ===";
    }
    const deltaLine =
      frame.deltas.length > 0
        ? `DELTA: ${frame.deltas.join(" | ")}`
        : "DELTA: NO_STATE_TRANSITION";
    return [
      `=== FLIGHT RECORDER // TICK #${frame.tickIndex}/${frames.length} @ ${frame.recordedAt} ===`,
      deltaLine,
      frame.retroView.terminalText,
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
    renderInspectorDump,
    getHistory,
    clear,
  };
}
