export function formatUnitsBigInt(raw, decimals = 18, maxFrac = 6) {
  if (raw === null || raw === undefined || raw === "") return null;
  const dec = Number(decimals);
  const val = BigInt(raw);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const base = 10n ** BigInt(dec);
  const whole = abs / base;
  const rem = abs % base;
  if (dec === 0 || rem === 0n) return `${neg ? "-" : ""}${whole.toString()}`;
  const fracStr = rem.toString().padStart(dec, "0").slice(0, maxFrac).replace(/0+$/, "");
  return fracStr ? `${neg ? "-" : ""}${whole.toString()}.${fracStr}` : `${neg ? "-" : ""}${whole.toString()}`;
}

export function buildUiCardState({ status = {}, rulePayload = {}, tokenInDecimals = 18, tokenOutDecimals = 6 } = {}) {
  const rule = rulePayload.rule || {};
  const lastExec = rulePayload.lastExecution || status.ruleSummary?.lastExecution || null;
  const lastDecision = rulePayload.lastDecision || status.ruleSummary?.lastDecision || null;
  const runnerState = rulePayload.runnerState || {};

  const amountInRaw = lastExec?.amountWei ?? lastDecision?.amountWei ?? null;
  const expectedOutRaw = rulePayload.expectedOutWei ?? lastExec?.expectedOutWei ?? null;
  const minOutRaw = rulePayload.amountOutMinimum ?? lastExec?.amountOutMinimum ?? null;
  const maxAllocRaw = status.maxAllocationWei ?? null;

  return {
    connection: {
      healthy: Boolean(status.healthy),
      lastTick: status.lastTick ?? null,
      error: status.error ?? null
    },
    controls: {
      ruleId: rule.ruleId ?? null,
      enabled: Boolean(rule.enabled),
      killed: Boolean(status.killed ?? runnerState.killed),
      dryRun: Boolean(rulePayload.dryRun ?? status.dryRun),
      maxSlippageBps: rule.settlement?.maxSlippageBps ?? 100
    },
    caps: {
      maxAllocationWei: maxAllocRaw,
      maxAllocationFormatted: formatUnitsBigInt(maxAllocRaw, tokenInDecimals, 6),
      executionsToday: Number(runnerState.executionsToday ?? 0),
      lastExecutionUnix: Number(runnerState.lastExecutionUnix ?? 0)
    },
    quote: {
      amountInRaw,
      amountInFormatted: formatUnitsBigInt(amountInRaw, tokenInDecimals, 6),
      expectedOutRaw,
      expectedOutFormatted: formatUnitsBigInt(expectedOutRaw, tokenOutDecimals, 6) ?? "Awaiting quoter",
      amountOutMinimumRaw: minOutRaw,
      amountOutMinimumFormatted: formatUnitsBigInt(minOutRaw, tokenOutDecimals, 6) ?? "Awaiting quoter"
    },
    lastActivity: {
      decisionAction: lastDecision?.action ?? null,
      decisionReason: lastDecision?.reason ?? null,
      executionMode: lastExec?.mode ?? null,
      txHash: lastExec?.txHash ?? null
    }
  };
}
