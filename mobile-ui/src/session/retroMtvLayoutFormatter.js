const SCREEN_CHANNELS = Object.freeze({
  LIVE_TRADES: { code: "CH-01", tabLabel: "01:TRADES", title: "LIVE TRADES" },
  TOP_UP_RULES: { code: "CH-02", tabLabel: "02:RULES", title: "TOP-UP RULES" },
  SLOTS_AND_TIMING: { code: "CH-03", tabLabel: "03:TIMING", title: "SLOTS & TIMING" },
  FALLBACK_QUEUE: { code: "CH-04", tabLabel: "04:QUEUE", title: "FALLBACK QUEUE" },
  RECEIPTS: { code: "CH-05", tabLabel: "05:RX", title: "RECEIPTS" },
  SECURITY: { code: "CH-06", tabLabel: "06:SEC", title: "SECURITY" },
});

export function getChannelMeta(screenName) {
  const key = String(screenName || "LIVE_TRADES").trim().toUpperCase();
  return (
    SCREEN_CHANNELS[key] || {
      code: "CH-00",
      tabLabel: `00:${key}`,
      title: key,
    }
  );
}

export function formatRetroChannelHeader(navState = {}, screenModel = {}) {
  const activeScreen = String(navState.activeScreen || "LIVE_TRADES").toUpperCase();
  const channel = getChannelMeta(activeScreen);
  const bridgeStatus = String(screenModel.bridgeStatus || "LIVE").toUpperCase();
  const paused = Boolean(screenModel.paused);
  const deckState = paused ? "PAUSED" : "RUNNING";
  const slotsUsed = Number(screenModel.summary?.slotsUsed ?? navState.badges?.slotsUsed ?? 0);
  const maxTokenSlots = Number(
    screenModel.summary?.maxTokenSlots ?? navState.badges?.maxTokenSlots ?? 0,
  );

  const topLine = `[${channel.code} // ${channel.title}]  SIGNAL:${bridgeStatus}  SLOTS:[${slotsUsed}/${maxTokenSlots}]`;
  const subLine = `DECK:${deckState}  ACTIVE:${Number(screenModel.summary?.activeTradeCount ?? 0)}  FB:${Number(screenModel.summary?.fallbackCount ?? 0)}`;

  return {
    channelCode: channel.code,
    channelTitle: channel.title,
    activeScreen,
    deckState,
    topLine,
    subLine,
  };
}

export function formatRetroTickerChyron(screenModel = {}, navState = {}) {
  const summary = screenModel.summary || {};
  const badges = navState.badges || {};
  const activeTrades = Array.isArray(screenModel.activeTrades) ? screenModel.activeTrades : [];
  const expiringCount =
    Number(badges.expiringHolds ?? 0) ||
    activeTrades.filter((t) => Boolean(t.isHoldExpiringSoon)).length;
  const fallbackCount = Number(summary.fallbackCount ?? badges.fallbackQueue ?? 0);
  const slotsUsed = Number(summary.slotsUsed ?? badges.slotsUsed ?? 0);
  const maxTokenSlots = Number(summary.maxTokenSlots ?? badges.maxTokenSlots ?? 0);
  const deck = screenModel.paused ? "HOLD-DECK" : "ON-AIR";

  const alertTag = expiringCount > 0 ? `ALERT:HOLD(${expiringCount})` : "HOLD:NOMINAL";
  return `>>> ${deck} | TRADES:${Number(summary.activeTradeCount ?? 0)} | SLOTS:${slotsUsed}/${maxTokenSlots} | QUEUE:${fallbackCount} | ${alertTag} <<<`;
}

export function formatRetroScreenSections(screenModel = {}, navState = {}) {
  const activeScreen = String(navState.activeScreen || "LIVE_TRADES").toUpperCase();
  const trades = Array.isArray(screenModel.trades) ? screenModel.trades : [];
  const fallbackQueue = Array.isArray(screenModel.fallbackQueue) ? screenModel.fallbackQueue : [];
  const receipts = Array.isArray(screenModel.receipts) ? screenModel.receipts : [];
  const rules = Array.isArray(screenModel.topUpSlice?.rules) ? screenModel.topUpSlice.rules : [];

  const tradeLines = trades.map((t, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const holdTag =
      t.holdRemainingMs !== null && t.holdRemainingMs !== undefined
        ? `${Math.ceil(Number(t.holdRemainingMs) / 1000)}s${t.isHoldExpiringSoon ? "!" : ""}`
        : "NONE";
    const pnl = t.pnlText ? ` ${t.pnlText}` : "";
    return `${num} ${t.symbol} ${t.side} CH:${t.chainId ?? "?"}${pnl} [${t.status}] HOLD:${holdTag}`;
  });

  const ruleLines = rules.map((r) => {
    const stateTag = r.enabled ? "ON" : "OFF";
    const loopTag = r.loop?.enabled ? `LOOP:${r.loop.maxLoops || "INF"}` : "LOOP:OPT-IN";
    const holdMode = r.manualTiming?.maxHoldManual ? `MAN(${r.maxHoldMs}ms)` : "AUTO";
    const cdMode = r.manualTiming?.cooldownManual ? `MAN(${r.cooldownMs}ms)` : "AUTO";
    return `${r.id} [${stateTag}] ${loopTag} HOLD:${holdMode} CD:${cdMode}`;
  });

  const fallbackLines = fallbackQueue.map((item, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    return `${num} ${item.id || "FB"} REASON:${item.reason || "GUARDRAIL_BLOCKED"}`;
  });

  const receiptLines = receipts.map((rx, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    return `${num} ${rx.id || "RX"} [${rx.status || "RECORDED"}]`;
  });

  const switcher = Object.keys(SCREEN_CHANNELS).map((screenKey) => {
    const meta = getChannelMeta(screenKey);
    return {
      screen: screenKey,
      tabLabel: meta.tabLabel,
      active: screenKey === activeScreen,
    };
  });

  let primarySection;
  if (activeScreen === "TOP_UP_RULES") {
    primarySection = { heading: "> TOP-UP RULE DECK", lines: ruleLines };
  } else if (activeScreen === "SLOTS_AND_TIMING") {
    primarySection = {
      heading: "> SLOTS & MANUAL TIMING DECK",
      lines: [
        `MAX_TOKEN_SLOTS: ${Number(screenModel.summary?.maxTokenSlots ?? 0)}`,
        ...ruleLines,
      ],
    };
  } else if (activeScreen === "FALLBACK_QUEUE") {
    primarySection = { heading: "> FALLBACK QUEUE DECK", lines: fallbackLines };
  } else if (activeScreen === "RECEIPTS") {
    primarySection = { heading: "> EXECUTION RECEIPTS DECK", lines: receiptLines };
  } else if (activeScreen === "SECURITY") {
    primarySection = {
      heading: "> SESSION & SECURITY DECK",
      lines: [
        `BRIDGE: ${String(screenModel.bridgeStatus || "LIVE").toUpperCase()}`,
        `DECK_PAUSED: ${Boolean(screenModel.paused) ? "YES" : "NO"}`,
      ],
    };
  } else {
    primarySection = { heading: "> ACTIVE TRADES & POSITIONS", lines: tradeLines };
  }

  return {
    activeScreen,
    header: formatRetroChannelHeader(navState, screenModel),
    ticker: formatRetroTickerChyron(screenModel, navState),
    primarySection,
    sections: {
      trades: tradeLines,
      rules: ruleLines,
      fallbackQueue: fallbackLines,
      receipts: receiptLines,
    },
    switcher,
  };
}
