export const RULE_STATUS = {
  DRAFT: "draft",
  ACTIVE: "active",
  PAUSED: "paused",
  TRIGGERED: "triggered",
};

export function createRule({
  id,
  name,
  chainId,
  triggerType,
  params,
  actionType,
  actionParams,
  sessionPolicy,
}) {
  return {
    id,
    name,
    chainId,
    status: RULE_STATUS.DRAFT,
    trigger: { type: triggerType, params },
    action: { type: actionType, params: actionParams },
    sessionPolicy: {
      expiresAt: sessionPolicy?.expiresAt ?? null,
      maxSpendWei: sessionPolicy?.maxSpendWei ?? "0",
      allowedTargets: sessionPolicy?.allowedTargets ?? [],
      maxGasGwei: sessionPolicy?.maxGasGwei ?? null,
    },
    createdAt: new Date().toISOString(),
  };
}
