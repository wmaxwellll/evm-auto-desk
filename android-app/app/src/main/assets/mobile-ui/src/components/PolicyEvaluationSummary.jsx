import React from "react";
import { View, Text } from "react-native";

export function PolicyEvaluationSummary({ evaluation }) {
  if (!evaluation || typeof evaluation !== "object") {
    return (
      <View style={{ marginTop: 8 }}>
        <Text style={{ fontSize: 12, opacity: 0.7 }}>
          Policy Eval: awaiting first runner evaluation
        </Text>
      </View>
    );
  }

  const triggerMet = Boolean(evaluation?.trigger?.triggerMet);
  const triggerKind = evaluation?.trigger?.kind ?? "unknown";
  const triggerDetail = evaluation?.trigger?.detail ?? "";

  const policyAction = evaluation?.policy?.action ?? "skip";
  const policyReason = evaluation?.policy?.reason ?? "pending";
  const dryRun = evaluation?.dryRun !== undefined ? Boolean(evaluation.dryRun) : true;

  return (
    <View
      style={{
        marginTop: 8,
        paddingTop: 8,
        borderTopWidth: 1,
        borderColor: "rgba(128,128,128,0.2)"
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: "600" }}>
        Trigger: {triggerMet ? "MET" : "NOT MET"} ({triggerKind})
      </Text>
      <Text style={{ fontSize: 12, opacity: 0.85 }}>
        Policy: {policyAction} — {policyReason} {dryRun ? "[dry-run]" : "[live]"}
      </Text>
      {triggerDetail ? (
        <Text style={{ fontSize: 11, opacity: 0.7, marginTop: 2 }}>
          {triggerDetail}
        </Text>
      ) : null}
    </View>
  );
}
