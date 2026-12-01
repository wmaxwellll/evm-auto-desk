export function formatWorkflowRunSummary(run = {}) {
  if (!run || typeof run !== "object") {
    return {
      runId: "unknown",
      status: "UNKNOWN",
      badge: "UNKNOWN",
      legLabel: "Leg 0/0",
      detail: "No run data",
      txHash: null,
      reasons: [],
      isActive: false,
      needsAttention: false,
    };
  }

  const runId = String(run.runId || run.id || "workflow-run");
  const status = String(run.status || run.snapshot?.status || "PENDING").toUpperCase();
  const legs = Array.isArray(run.legs)
    ? run.legs
    : Array.isArray(run.snapshot?.legs)
      ? run.snapshot.legs
      : [];
  const rawIdx =
    typeof run.activeLegIndex === "number"
      ? run.activeLegIndex
      : typeof run.snapshot?.activeLegIndex === "number"
        ? run.snapshot.activeLegIndex
        : 0;
  const totalLegs = legs.length > 0 ? legs.length : Math.max(rawIdx + 1, 1);
  const currentLegNum =
    status === "COMPLETED" ? totalLegs : Math.min(Math.max(rawIdx + 1, 1), totalLegs);
  const currentLeg = legs[Math.min(Math.max(rawIdx, 0), Math.max(legs.length - 1, 0))] || null;
  const legKind = currentLeg?.kind || currentLeg?.type || currentLeg?.chain || null;
  const legLabel = legKind
    ? `Leg ${currentLegNum}/${totalLegs} (${legKind})`
    : `Leg ${currentLegNum}/${totalLegs}`;

  const reasons = Array.isArray(run.reasons)
    ? run.reasons.filter(Boolean)
    : Array.isArray(run.snapshot?.reasons)
      ? run.snapshot.reasons.filter(Boolean)
      : [];

  const txHash =
    run.destinationTxHash ||
    run.txHash ||
    run.lastTxHash ||
    run.snapshot?.destinationTxHash ||
    run.snapshot?.lastTxHash ||
    null;

  const isActive =
    status === "RUNNING" ||
    status === "PENDING" ||
    status === "ACTIVE" ||
    status === "IN_FLIGHT_BRIDGE";
  const needsAttention = status === "PAUSED" || status === "FAILED" || reasons.length > 0;

  let badge = status;
  if (status === "IN_FLIGHT_BRIDGE") badge = "BRIDGING";
  else if (status === "PAUSED") badge = "PAUSED / APPROVAL";
  else if (status === "COMPLETED") badge = "SETTLED";
  else if (status === "FAILED") badge = "FAILED";

  const detailParts = [legLabel];
  if (status === "IN_FLIGHT_BRIDGE") {
    detailParts.push("Awaiting bridge settlement");
  } else if (status === "COMPLETED") {
    detailParts.push("All legs settled");
  } else if (reasons.length > 0) {
    detailParts.push(reasons.join(", "));
  }
  if (txHash) {
    detailParts.push(`tx:${String(txHash).slice(0, 10)}`);
  }

  return {
    runId,
    status,
    badge,
    legLabel,
    detail: detailParts.join(" · "),
    txHash,
    reasons,
    isActive,
    needsAttention,
  };
}

export function formatWorkflowRunsForUi(workflowRuns = []) {
  if (!Array.isArray(workflowRuns)) return [];
  return workflowRuns.map((run) => formatWorkflowRunSummary(run));
}

export function renderWorkflowStatusText(workflowRuns = []) {
  const items = formatWorkflowRunsForUi(workflowRuns);
  if (items.length === 0) {
    return "No cross-chain workflows";
  }
  return items
    .map((item) => `[${item.badge}] ${item.runId}: ${item.detail}`)
    .join("\n");
}
