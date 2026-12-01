import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { CNTRL_BRAND, CNTRL_COLORS, CNTRL_SPACING } from "../theme/cntrlTheme";

function StatusPill({ label, accentColor }) {
  return (
    <View style={[styles.pill, { borderColor: accentColor }]}>
      <View style={[styles.pillDot, { backgroundColor: accentColor }]} />
      <Text style={[styles.pillText, { color: accentColor }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export default function CntrlStatusCard({ card }) {
  const connection = card?.connection ?? {};
  const controls = card?.controls ?? {};
  const caps = card?.caps ?? {};
  const quote = card?.quote ?? {};
  const lastActivity = card?.lastActivity ?? {};

  const isHealthy = Boolean(connection.healthy) && !connection.error;
  const isKilled = Boolean(controls.killed);
  const isDryRun = Boolean(controls.dryRun);
  const isEnabled = Boolean(controls.enabled);
  const isAwaitingQuote =
    quote.expectedOutFormatted === "Awaiting quoter" || quote.expectedOutRaw == null;

  const healthAccent = isKilled || !isHealthy ? CNTRL_COLORS.red : CNTRL_COLORS.blue;
  const modeAccent = isKilled ? CNTRL_COLORS.red : isDryRun ? CNTRL_COLORS.yellow : CNTRL_COLORS.blue;
  const ruleAccent = isEnabled ? CNTRL_COLORS.yellow : CNTRL_COLORS.textSecondary;
  const quoteAccent = isAwaitingQuote ? CNTRL_COLORS.yellow : CNTRL_COLORS.blue;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.brandBlock}>
          <Text style={styles.brandTitle}>{CNTRL_BRAND.name}</Text>
          <Text style={styles.tagline}>{CNTRL_BRAND.tagline}</Text>
        </View>
        <StatusPill
          label={isKilled ? "KILLED" : isHealthy ? "LIVE ENGINE" : "OFFLINE"}
          accentColor={healthAccent}
        />
      </View>

      <View style={styles.pillRow}>
        <StatusPill label={isDryRun ? "DRY RUN" : "LIVE MODE"} accentColor={modeAccent} />
        <StatusPill label={isEnabled ? "RULE ON" : "RULE OFF"} accentColor={ruleAccent} />
        <StatusPill
          label={`SLIP ${(controls.maxSlippageBps ?? 100) / 100}%`}
          accentColor={CNTRL_COLORS.blue}
        />
      </View>

      <View style={styles.sectionBox}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>QUOTE READOUT</Text>
          <Text style={[styles.sectionTag, { color: quoteAccent }]}>
            {isAwaitingQuote ? "AWAITING QUOTER" : "QUOTED"}
          </Text>
        </View>

        <View style={styles.metricRow}>
          <Text style={styles.metricLabel}>Amount In</Text>
          <Text style={styles.metricValue}>{quote.amountInFormatted ?? "0.000"}</Text>
        </View>
        <View style={styles.metricRow}>
          <Text style={styles.metricLabel}>Expected Out</Text>
          <Text style={[styles.metricValue, { color: quoteAccent }]}>
            {quote.expectedOutFormatted ?? "Awaiting quoter"}
          </Text>
        </View>
        <View style={styles.metricRow}>
          <Text style={styles.metricLabel}>Min Out (Slippage)</Text>
          <Text style={[styles.metricValue, { color: quoteAccent }]}>
            {quote.amountOutMinimumFormatted ?? "Awaiting quoter"}
          </Text>
        </View>
      </View>

      <View style={styles.footerRow}>
        <Text style={styles.footerText} numberOfLines={1}>
          Cap: {caps.maxAllocationFormatted ?? "0"} · Runs: {caps.executionsToday ?? 0}
        </Text>
        <Text style={styles.footerText} numberOfLines={1}>
          {lastActivity.decisionAction ?? "skip"} ({lastActivity.decisionReason ?? "idle"})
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
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: CNTRL_SPACING.sm,
  },
  brandBlock: {
    flexShrink: 1,
  },
  brandTitle: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: 0.5,
    fontVariant: ["tabular-nums"],
  },
  tagline: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: CNTRL_SPACING.xs,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CNTRL_COLORS.surfaceAlt,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    gap: 6,
  },
  pillDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pillText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
    fontVariant: ["tabular-nums"],
  },
  sectionBox: {
    backgroundColor: CNTRL_COLORS.bg,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: CNTRL_SPACING.radius - 2,
    padding: CNTRL_SPACING.sm,
    gap: 8,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  sectionTitle: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  sectionTag: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  metricRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  metricLabel: {
    color: CNTRL_COLORS.textSecondary,
    fontSize: 13,
  },
  metricValue: {
    color: CNTRL_COLORS.textPrimary,
    fontSize: 14,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: CNTRL_SPACING.sm,
    paddingTop: 2,
  },
  footerText: {
    color: CNTRL_COLORS.textMuted,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
});
