import React, { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { CNTRL_COLORS, CNTRL_SPACING } from "../theme/cntrlTheme";

const RULE_URL = process.env.EXPO_PUBLIC_RULE_URL || "http://127.0.0.1:8788/rule";
const DESK_TOKEN = process.env.EXPO_PUBLIC_DESK_TOKEN || "";

export default function CntrlControlBar({ card, onUpdated }) {
  const [busyAction, setBusyAction] = useState(null);
  const [actionError, setActionError] = useState(null);

  const controls = card?.controls ?? {};
  const isEnabled = Boolean(controls.enabled);
  const isKilled = Boolean(controls.killed);

  async function postRulePatch(patch, actionKey) {
    if (busyAction) return;
    setBusyAction(actionKey);
    setActionError(null);

    const headers = {
      "Content-Type": "application/json",
      ...(DESK_TOKEN
        ? { Authorization: `Bearer ${DESK_TOKEN}`, "x-desk-token": DESK_TOKEN }
        : {}),
    };

    try {
      const res = await fetch(RULE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(patch),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}${text ? `: ${text}` : ""}`);
      }

      if (typeof onUpdated === "function") {
        await onUpdated();
      }
    } catch (err) {
      setActionError(err?.message || "rule_post_failed");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <TouchableOpacity
          style={[
            styles.btn,
            styles.ruleBtn,
            isEnabled && styles.ruleBtnActive,
            Boolean(busyAction) && styles.btnDisabled,
          ]}
          disabled={Boolean(busyAction)}
          onPress={() => postRulePatch({ enabled: !isEnabled }, "toggle_rule")}
        >
          <Text
            style={[
              styles.btnText,
              isEnabled ? styles.darkText : styles.yellowText,
            ]}
          >
            {busyAction === "toggle_rule"
              ? "UPDATING..."
              : isEnabled
              ? "RULE: ON (TAP OFF)"
              : "RULE: OFF (TAP ON)"}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.btn,
            styles.killBtn,
            isKilled && styles.killBtnActive,
            Boolean(busyAction) && styles.btnDisabled,
          ]}
          disabled={Boolean(busyAction)}
          onPress={() => postRulePatch({ killed: !isKilled }, "toggle_kill")}
        >
          <Text
            style={[
              styles.btnText,
              isKilled ? styles.lightText : styles.redText,
            ]}
          >
            {busyAction === "toggle_kill"
              ? "KILLING..."
              : isKilled
              ? "KILLED (CLEAR)"
              : "KILL SWITCH"}
          </Text>
        </TouchableOpacity>
      </View>

      {actionError ? (
        <Text style={styles.errorText} numberOfLines={2}>
          CMD ERR: {actionError}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: CNTRL_COLORS.surface,
    borderColor: CNTRL_COLORS.border,
    borderWidth: 1,
    borderRadius: CNTRL_SPACING.radius,
    padding: CNTRL_SPACING.sm,
    gap: CNTRL_SPACING.xs,
  },
  row: {
    flexDirection: "row",
    gap: CNTRL_SPACING.sm,
  },
  btn: {
    flex: 1,
    borderWidth: 1.5,
    borderRadius: CNTRL_SPACING.radius - 2,
    paddingVertical: 11,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  ruleBtn: {
    backgroundColor: CNTRL_COLORS.surfaceAlt,
    borderColor: CNTRL_COLORS.yellow,
  },
  ruleBtnActive: {
    backgroundColor: CNTRL_COLORS.yellow,
    borderColor: CNTRL_COLORS.yellow,
  },
  killBtn: {
    backgroundColor: CNTRL_COLORS.surfaceAlt,
    borderColor: CNTRL_COLORS.red,
  },
  killBtnActive: {
    backgroundColor: CNTRL_COLORS.red,
    borderColor: CNTRL_COLORS.red,
  },
  btnDisabled: {
    opacity: 0.55,
  },
  btnText: {
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.5,
    fontVariant: ["tabular-nums"],
  },
  darkText: {
    color: CNTRL_COLORS.bg,
  },
  lightText: {
    color: CNTRL_COLORS.textPrimary,
  },
  yellowText: {
    color: CNTRL_COLORS.yellow,
  },
  redText: {
    color: CNTRL_COLORS.red,
  },
  errorText: {
    color: CNTRL_COLORS.red,
    fontSize: 11,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
});
