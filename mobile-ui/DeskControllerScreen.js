import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { buildUiCardState } from "./uiCardState";

export default function DeskControllerScreen({
  statusUrl = "http://127.0.0.1:8787",
  controlUrl = "http://127.0.0.1:8788",
  token = "",
  pollIntervalMs = 4000,
  tokenInDecimals = 18,
  tokenOutDecimals = 6
}) {
  const [card, setCard] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  const [uiError, setUiError] = useState(null);
  const inFlightRef = useRef(false);

  const cleanStatusBase = statusUrl.replace(/\/+$/, "");
  const cleanControlBase = controlUrl.replace(/\/+$/, "");

  const fetchJson = useCallback(async (url, { method = "GET", body, auth = false } = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const headers = { Accept: "application/json" };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (auth) {
        if (!token) throw new Error("Missing DESK_API_TOKEN");
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });

      const rawText = await res.text();
      const parsed = rawText ? JSON.parse(rawText) : null;
      if (!res.ok) {
        throw new Error(parsed?.error || `${method} ${url} failed (${res.status})`);
      }
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }, [token]);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const [status, rulePayload] = await Promise.all([
        fetchJson(`${cleanStatusBase}/status`),
        fetchJson(`${cleanControlBase}/rule`)
      ]);
      setCard(
        buildUiCardState({
          status,
          rulePayload,
          tokenInDecimals,
          tokenOutDecimals
        })
      );
      setUiError(null);
    } catch (err) {
      setUiError(err.message || "Failed to poll runner");
    } finally {
      inFlightRef.current = false;
    }
  }, [cleanControlBase, cleanStatusBase, fetchJson, tokenInDecimals, tokenOutDecimals]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) await refresh();
    };
    run();
    const id = setInterval(run, pollIntervalMs);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [pollIntervalMs, refresh]);

  const handleEnableRule = async () => {
    setBusyAction("enable");
    try {
      await fetchJson(`${cleanControlBase}/rule`, {
        method: "POST",
        body: { enabled: true },
        auth: true
      });
      await refresh();
    } catch (err) {
      setUiError(err.message || "Enable failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleKillSwitch = async () => {
    setBusyAction("kill");
    try {
      await fetchJson(`${cleanControlBase}/kill`, {
        method: "POST",
        body: { reason: "mobile_ui_kill" },
        auth: true
      });
      await refresh();
    } catch (err) {
      setUiError(err.message || "Kill-switch failed");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.title}>DeFi Super Controller</Text>

      {uiError ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{uiError}</Text>
        </View>
      ) : null}

      {!card ? (
        <View style={styles.card}>
          <ActivityIndicator />
          <Text style={styles.muted}>Polling runner telemetry...</Text>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.row}>
            Healthy: {card.connection.healthy ? "YES" : "NO"} | Dry-Run:{" "}
            {card.controls.dryRun ? "ON" : "LIVE"} | Killed:{" "}
            {card.controls.killed ? "YES" : "NO"}
          </Text>
          <Text style={styles.row}>
            Rule: {card.controls.ruleId || "none"} (Enabled:{" "}
            {card.controls.enabled ? "true" : "false"})
          </Text>
          <Text style={styles.row}>
            Executions Today: {card.caps.executionsToday} | Max Cap:{" "}
            {card.caps.maxAllocationFormatted ?? "0"}
          </Text>
          <Text style={styles.row}>
            Amount In: {card.quote.amountInFormatted ?? "0"}
          </Text>
          <Text style={styles.row}>
            Expected Out: {card.quote.expectedOutFormatted}
          </Text>
          <Text style={styles.row}>
            Min Out ({card.controls.maxSlippageBps} bps):{" "}
            {card.quote.amountOutMinimumFormatted}
          </Text>
          <Text style={styles.row}>
            Last Decision: {card.lastActivity.decisionAction || "none"} (
            {card.lastActivity.decisionReason || "n/a"})
          </Text>
          <Text style={styles.row}>
            Last Tick: {card.connection.lastTick || "n/a"}
          </Text>
        </View>
      )}

      <View style={styles.actions}>
        <Pressable
          style={[styles.btn, styles.enableBtn, busyAction !== null && styles.disabledBtn]}
          disabled={busyAction !== null}
          onPress={handleEnableRule}
        >
          <Text style={styles.btnText}>
            {busyAction === "enable" ? "Enabling..." : "Enable Rule"}
          </Text>
        </Pressable>

        <Pressable
          style={[styles.btn, styles.killBtn, busyAction !== null && styles.disabledBtn]}
          disabled={busyAction !== null}
          onPress={handleKillSwitch}
        >
          <Text style={styles.btnText}>
            {busyAction === "kill" ? "Killing..." : "Emergency Kill"}
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, backgroundColor: "#0f172a" },
  title: { fontSize: 20, fontWeight: "700", color: "#f8fafc", marginBottom: 12 },
  card: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 14,
    gap: 6,
    marginBottom: 16
  },
  row: { color: "#e2e8f0", fontSize: 14 },
  muted: { color: "#94a3b8", marginTop: 8 },
  errorBox: {
    backgroundColor: "#7f1d1d",
    borderRadius: 8,
    padding: 10,
    marginBottom: 12
  },
  errorText: { color: "#fecaca", fontSize: 13 },
  actions: { flexDirection: "row", gap: 12 },
  btn: { flex: 1, paddingVertical: 14, borderRadius: 10, alignItems: "center" },
  enableBtn: { backgroundColor: "#15803d" },
  killBtn: { backgroundColor: "#b91c1c" },
  disabledBtn: { opacity: 0.5 },
  btnText: { color: "#ffffff", fontWeight: "700", fontSize: 15 }
});
