import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { CNTRL_COLORS, CNTRL_SPACING } from "../theme/cntrlTheme";

function Badge({ label, color }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.badgeText, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function Metric({ label, value, valueColor }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text
        style={[styles.value, valueColor ? { color: valueColor } : null]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

export default function CntrlPerpSimCard({ perpSim }) {
  const sim = perpSim ?? {};
  const prices = sim.prices ?? {};
  const exposure = sim.exposure ?? {};
  const pnl = sim.pnl ?? {};
  const guardrails = sim.guardrails ?? {};
  const lastDecision = sim.lastDecision ?? {};

  const isEnabled = Boolean(sim.enabled);
  const isHaltedByKill = Boolean(guardrails.haltedByKillSwitch);
  const spreadBps = Number(prices.spreadBps ?? 0);
  const maxSpreadBps = Number(prices.maxAllowedSpreadBps ?? 35);
  const spreadExceeded =
    guardrails.withinSpreadLimit === false || spreadBps > maxSpreadBps;
  const riskTripped =
    guardrails.withinLeverageCap === false ||
    guardrails.withinMarginBuffer === false ||
    guardrails.withinDailyLossLimit === false;

  const statusColor = isHaltedByKill
    ? CNTRL_COLORS.red
    : isEnabled
    ? CNTRL_COLORS.blue
    : CNTRL_COLORS.yellow;

  const spreadColor = isHaltedByKill
    ? CNTRL_COLORS.red
    : spreadExceeded
    ? CNTRL_COLORS.yellow
    : CNTRL_COLORS.blue;

  const guardrailColor = isHaltedByKill || riskTripped
    ? CNTRL_COLORS.red
    : CNTRL_COLORS.blue;

  const sideLabel = String(sim.side ?? "flat").toUpperCase();
  const marketLabel = sim.marketId ?? "PERP-SIM";
  const decisionLabel = `${String(lastDecision.action ?? "skip").toUpperCase()} · ${
    lastDecision.reason ?? "idle"
  }`;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleGroup}>
          <Text style={styles.title}>{marketLabel}</Text>
          <Text style={styles.subtitle}>
            SIMULATED ONLY · SIDE: {sideLabel}
          </Text>
        </View>
        <Badge
          label={isHaltedByKill ? "KILLED" : isEnabled ? "SIM ACTIVE" : "SIM OFF"}
          color={statusColor}
        />
      </View>

      <View style={styles.badgeRow}>
        <Badge label="MODE: SIMULATED" color={CNTRL_COLORS.yellow} />
        <Badge
          label={`SPREAD ${spreadBps}/${maxSpreadBps} BPS`}
          color={spreadColor}
        />
        <Badge
          label={`LEV ${exposure.effectiveLeverage ?? "0.00"}x / ${
            exposure.maxLeverageX ?? 2
          }x`}
          color={guardrailColor}
        />
      </View>

      <View style={styles.panel}>
        <Text style={styles.panelTitle}>PRICES & FUNDING</Text>
        <Metric label="Mark Price" value={prices.markPrice ?? "—"} />
        <Metric label="Index Price" value={prices.indexPrice ?? "—"} />
        <Metric
          label="Funding Rate"
          value={`${prices.fundingRateBps ?? 0} bps`}
          valueColor={
            Number(prices.fundingRateBps ?? 0) !== 0
              ? CNTRL_COLORS.yellow
              : CNTRL_COLORS.textPrimary
          }
        />
      </View>

      <View style={styles.panel}>
        <Text style={styles.panelTitle}>MARGIN & SIM PNL</Text>
        <Metric
          label="Collateral / Cap"
          value={`${exposure.collateralQuote ?? "0.00"} / ${
            exposure.maxNotionalQuote ?? "0.00"
          }`}
        />
        <Metric
          label="Notional / Min Buf"
          value={`${exposure.notionalQuote ?? "0.00"} / ${
            exposure.minMarginBufferBps ?? 0
          } bps`}
        />
        <Metric
          label="Realized Sim PnL"
          value={pnl.realizedSimPnlQuote ?? "0.00"}
          valueColor={CNTRL_COLORS.blue}
        />
        <Metric
          label="Net Funding Paid"
          value={pnl.netFundingPaidQuote ?? "0.00"}
          valueColor={CNTRL_COLORS.yellow}
        />
      </View>

      <View style={styles.footer}>
        <Text style={[styles.footerText, { color: guardrailColor }]} numberOfLines={1}>
          {decisionLabel}
        </Text>
        <Text style={styles.footerText} numberOfLines={1}>
          Target: {lastDecision.targetNotionalQuote ?? "0.00"}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: CNTRL_COLORS.surface,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: CNTRL_SPACING.radius,
    padding: CNTRL_SPACING.md,
    gap: CNTRL_SPACING.sm,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: CNTRL_SPACING.sm,
  },
  titleGroup: {
    flexShrink: 1,
  },
  title: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 0.4,
    fontVariant: ["tabular-nums"],
  },
  subtitle: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: CNTRL_SPACING.xs,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CNTRL_COLORS.surfaceAlt,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 9,
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.3,
    fontVariant: ["tabular-nums"],
  },
  panel: {
    backgroundColor: CNTRL_COLORS.bg,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: CNTRL_SPACING.radius - 2,
    padding: CNTRL_SPACING.sm,
    gap: 6,
  },
  panelTitle: {
    color: CNTRL_COLORS.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  label: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 12,
  },
  value: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  footer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: CNTRL_SPACING.sm,
    paddingTop: 2,
  },
  footerText: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
});
