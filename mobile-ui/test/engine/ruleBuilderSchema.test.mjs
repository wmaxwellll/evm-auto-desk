import test from "node:test";
import assert from "node:assert/strict";

import {
  validateRuleDraft,
  serializeRuleForUi,
  parseSerializedRule,
} from "../../src/engine/ruleBuilderSchema.js";

const ROUTER_ADDR = "0x2626664c2603336E57B271c5C0b26F421741e481";
const BAD_ADDR = "not-an-evm-address";

test("validateRuleDraft normalizes a valid multi-action rule draft", () => {
  const res = validateRuleDraft({
    id: "rule-1",
    name: "Base ETH Drop -> Bridge -> Aave Supply",
    chainId: 8453,
    maxGasGwei: 30,
    sessionId: "wc-session-1",
    trigger: {
      kind: "PRICE_DROP_PCT",
      params: { symbol: "ETH", thresholdPct: 6 },
    },
    actions: [
      {
        stepId: "swap-step",
        kind: "SWAP",
        target: ROUTER_ADDR,
        slippageBps: 75,
        amountWei: "250000000",
      },
      {
        kind: "BRIDGE",
        slippageBps: 50,
        amountWei: "95000000000000000",
      },
    ],
  });

  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.rule.chainId, 8453);
  assert.equal(res.rule.actions.length, 2);
  assert.equal(res.rule.actions[0].stepId, "swap-step");
  assert.equal(res.rule.actions[1].stepId, "step-2");
});

test("validateRuleDraft collects errors for invalid fields and bounds", () => {
  const res = validateRuleDraft({
    name: "",
    chainId: 0,
    maxGasGwei: -5,
    sessionId: "   ",
    trigger: { kind: "UNKNOWN_TRIGGER" },
    actions: [
      {
        kind: "BAD_ACTION",
        target: BAD_ADDR,
        slippageBps: 9000,
      },
    ],
  });

  assert.equal(res.valid, false);
  assert.ok(res.errors.length >= 6);
  assert.ok(res.errors.some((msg) => msg.includes("Rule name is required")));
  assert.ok(res.errors.some((msg) => msg.includes("chainId")));
  assert.ok(res.errors.some((msg) => msg.includes("Unsupported trigger kind")));
  assert.ok(res.errors.some((msg) => msg.includes("unsupported kind")));
  assert.ok(res.errors.some((msg) => msg.includes("valid EVM address")));
  assert.ok(res.errors.some((msg) => msg.includes("slippageBps")));
  assert.ok(res.errors.some((msg) => msg.includes("maxGasGwei")));
});

test("serializeRuleForUi and parseSerializedRule round-trip valid JSON and reject invalid inputs", () => {
  const validDraft = {
    name: "Inactivity Sweep Rule",
    chainId: 42161,
    trigger: { kind: "INACTIVITY_SWEEP", params: { days: 90 } },
    actions: [{ kind: "NATIVE_SWEEP", target: ROUTER_ADDR, slippageBps: 0, amountWei: "0" }],
  };

  const serialized = serializeRuleForUi(validDraft);
  const parsed = parseSerializedRule(serialized);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.rule.name, "Inactivity Sweep Rule");
  assert.equal(parsed.rule.chainId, 42161);

  assert.throws(
    () => serializeRuleForUi({ name: "", chainId: 1, trigger: { kind: "PRICE_DROP_PCT" }, actions: [] }),
    /Cannot serialize invalid rule/
  );
  assert.throws(() => parseSerializedRule("{bad json"), SyntaxError);
  assert.throws(() => parseSerializedRule(""), /non-empty string/);
});
