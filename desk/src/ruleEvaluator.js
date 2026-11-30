import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { isAddress, getAddress } from "ethers";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RULE_PATH = path.join(__dirname, "..", "rule.json");

export function loadRule() {
  return JSON.parse(fs.readFileSync(RULE_PATH, "utf8"));
}

export function saveRuleAtomic(nextRule) {
  const tmpPath = `${RULE_PATH}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextRule, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, RULE_PATH);
}

export function validateRulePatch(current, patch) {
  const next = JSON.parse(JSON.stringify(current));
  if (typeof patch.enabled === "boolean") {
    next.enabled = patch.enabled;
  }
  if (patch.settlement && typeof patch.settlement === "object") {
    if (typeof patch.settlement.dexName === "string" && patch.settlement.dexName.trim()) {
      next.settlement.dexName = patch.settlement.dexName.trim().slice(0, 64);
    }
    for (const key of ["routerAddress", "tokenIn", "tokenOut"]) {
      if (patch.settlement[key] !== undefined) {
        if (!isAddress(patch.settlement[key])) {
          throw new Error(`Invalid EVM address for settlement.${key}`);
        }
        next.settlement[key] = getAddress(patch.settlement[key]);
      }
    }
    if (patch.settlement.maxSlippageBps !== undefined) {
      const slip = Number(patch.settlement.maxSlippageBps);
      if (!Number.isInteger(slip) || slip < 1 || slip > 2000) {
        throw new Error("maxSlippageBps must be an integer between 1 and 2000");
      }
      next.settlement.maxSlippageBps = slip;
    }
  }
  if (patch.trigger && typeof patch.trigger === "object") {
    if (patch.trigger.requestedAmountWei !== undefined) {
      const amt = BigInt(patch.trigger.requestedAmountWei);
      if (amt < 0n) throw new Error("requestedAmountWei must be >= 0");
      next.trigger.requestedAmountWei = amt.toString();
    }
  }
  if (patch.guardrails && typeof patch.guardrails === "object") {
    if (patch.guardrails.hardCapWei !== undefined) {
      const cap = BigInt(patch.guardrails.hardCapWei);
      if (cap < 0n) throw new Error("hardCapWei must be >= 0");
      next.guardrails.hardCapWei = cap.toString();
    }
    if (patch.guardrails.cooldownSeconds !== undefined) {
      const cd = Number(patch.guardrails.cooldownSeconds);
      if (!Number.isInteger(cd) || cd < 10 || cd > 86400) {
        throw new Error("cooldownSeconds must be an integer between 10 and 86400");
      }
      next.guardrails.cooldownSeconds = cd;
    }
  }
  return next;
}

export function evaluateRuleTick({ rule, vaultState, runnerState, nowSec }) {
  const vaultCap = BigInt(vaultState.maxAllocationWei || "0");
  const hardCap = BigInt(rule.guardrails.hardCapWei || vaultCap.toString());
  const effectiveCap =
    rule.guardrails.respectVaultMaxAllocation && vaultCap < hardCap
      ? vaultCap
      : hardCap;

  if (!rule.enabled) {
    return { action: "skip", reason: "rule_disabled", amountWei: "0", effectiveCapWei: effectiveCap.toString() };
  }
  if (
    rule.guardrails.sessionValidUntilUnix > 0 &&
    nowSec >= rule.guardrails.sessionValidUntilUnix
  ) {
    return { action: "skip", reason: "session_expired", amountWei: "0", effectiveCapWei: effectiveCap.toString() };
  }
  if (
    runnerState.lastExecutionUnix &&
    nowSec - runnerState.lastExecutionUnix < rule.guardrails.cooldownSeconds
  ) {
    return { action: "skip", reason: "cooldown_active", amountWei: "0", effectiveCapWei: effectiveCap.toString() };
  }
  if (runnerState.executionsToday >= rule.guardrails.maxExecutionsPerDay) {
    return { action: "skip", reason: "daily_limit_reached", amountWei: "0", effectiveCapWei: effectiveCap.toString() };
  }

  const requested = BigInt(rule.trigger.requestedAmountWei || "0");
  const cappedAmount = requested < effectiveCap ? requested : effectiveCap;

  if (cappedAmount <= 0n) {
    return { action: "skip", reason: "zero_capped_amount", amountWei: "0", effectiveCapWei: effectiveCap.toString() };
  }

  return {
    action: "execute",
    reason: "threshold_and_caps_satisfied",
    amountWei: cappedAmount.toString(),
    effectiveCapWei: effectiveCap.toString()
  };
}
