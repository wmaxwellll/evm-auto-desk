export function createFallbackApprovalExecutor({
  deckState,
  scopedExecutor,
  defaultTransportMode = "REOWN_WALLETCONNECT",
  binding = null,
} = {}) {
  if (!deckState || typeof deckState.getState !== "function" || typeof deckState.approveFallbackItem !== "function") {
    throw new Error("deckState with getState() and approveFallbackItem() is required");
  }
  if (!scopedExecutor || typeof scopedExecutor.executeScopedTopUp !== "function") {
    throw new Error("scopedExecutor with executeScopedTopUp() is required");
  }

  function currentSnapshot() {
    if (binding && typeof binding.getSnapshot === "function") {
      return binding.getSnapshot();
    }
    return deckState.getState();
  }

  async function approveAndExecute(
    itemId,
    {
      note = "USER_APPROVED_FALLBACK",
      overrideItem = {},
      transportMode = defaultTransportMode,
      nowMs = Date.now(),
      idempotencyKey = null,
    } = {},
  ) {
    const ts = Number(nowMs);
    const snapBefore = deckState.getState();
    const targetItem = (snapBefore.fallbackQueue || []).find((i) => i.id === itemId);

    if (!targetItem) {
      return {
        ok: false,
        error: "FALLBACK_ITEM_NOT_FOUND",
        itemId,
        snapshot: currentSnapshot(),
      };
    }

    deckState.approveFallbackItem(itemId, note, ts);

    const execItem = {
      ruleId: overrideItem.ruleId || targetItem.ruleId || itemId,
      chainId: overrideItem.chainId ?? targetItem.chainId,
      asset: overrideItem.asset || targetItem.asset,
      amountRaw: String(overrideItem.amountRaw ?? targetItem.amountRaw ?? "0"),
      target: overrideItem.target || targetItem.target,
      selector: overrideItem.selector || targetItem.selector,
      requireEip7702: overrideItem.requireEip7702 ?? false,
    };

    const execution = await scopedExecutor.executeScopedTopUp(execItem, {
      nowMs: ts,
      transportMode,
      idempotencyKey: idempotencyKey || `fallback-approve:${itemId}:${ts}`,
      approvedFromFallback: true,
      fallbackItemId: itemId,
    });

    const snapAfter = deckState.getState();
    const decision =
      (snapAfter.decisions || []).find((d) => d.itemId === itemId && d.action === "APPROVED") ||
      null;

    return {
      ok: Boolean(execution?.ok),
      itemId,
      decision,
      execution,
      snapshot: currentSnapshot(),
    };
  }

  return {
    approveAndExecute,
  };
}
