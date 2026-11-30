import test from "node:test";
import assert from "node:assert/strict";

import {
  computeMinimumOutWei,
  encodeErc20ApproveCalldata,
  encodeExactInputSingleCalldata,
} from "../../src/engine/swapCalldataEncoder.js";

import {
  evaluateAutoRevokeAllowances,
  evaluateInactivitySweepRule,
} from "../../src/engine/safetyFirewallEvaluator.js";

import {
  fetchSwapQuoteAndCalldata,
} from "../../src/engine/dexQuoteFetcher.js";

import {
  buildCrossChainBridgeAction,
  buildAaveSupplyAction,
} from "../../src/engine/crossChainProtocolBuilders.js";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const ROUTER_BASE = "0x2626664c2603336E57B271c5C0b26F421741e481";
const FLAGGED_SPENDER = "0x9999999999999999999999999999999999999999";
const ACCOUNT_ADDR = "0x1111111111111111111111111111111111111111";
const DEST_ADDR = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

test("swapCalldataEncoder computes slippage floor and encodes approve + exactInputSingle", () => {
  assert.equal(
    computeMinimumOutWei({ expectedOutWei: "1000000000", slippageBps: 50, maxAllowedSlippageBps: 300 }),
    "995000000"
  );
  assert.throws(
    () => computeMinimumOutWei({ expectedOutWei: "1000000000", slippageBps: 600, maxAllowedSlippageBps: 300 }),
    /exceeds maxAllowedSlippageBps/
  );

  const revokeCalldata = encodeErc20ApproveCalldata({ spender: ROUTER_BASE, amountWei: "0" });
  assert.equal(revokeCalldata.slice(0, 10), "0x095ea7b3");
  assert.equal(revokeCalldata.length, 138);
  assert.equal(revokeCalldata.slice(-64), "0".repeat(64));

  const swap = encodeExactInputSingleCalldata({
    tokenIn: USDC_BASE,
    tokenOut: WETH_BASE,
    fee: 500,
    recipient: ACCOUNT_ADDR,
    amountInWei: "5000000",
    expectedOutWei: "2000000000000000",
    slippageBps: 100,
    maxAllowedSlippageBps: 250,
  });
  assert.equal(swap.minOutWei, "1980000000000000");
  assert.equal(swap.calldata.slice(0, 10), "0x04e45aaf");
});

test("safetyFirewallEvaluator flags revocations and triggers inactivity sweeps", () => {
  const revokeRes = evaluateAutoRevokeAllowances({
    chainId: 8453,
    flaggedSpenders: [FLAGGED_SPENDER],
    allowances: [
      { tokenAddress: USDC_BASE, spender: FLAGGED_SPENDER, allowanceWei: "10000000", chainId: 8453 },
      { tokenAddress: USDC_BASE, spender: ROUTER_BASE, allowanceWei: "10000000", chainId: 8453 },
      { tokenAddress: USDC_BASE, spender: FLAGGED_SPENDER, allowanceWei: "0", chainId: 8453 },
    ],
  });
  assert.equal(revokeRes.shouldRevoke, true);
  assert.equal(revokeRes.revocations.length, 1);
  assert.equal(revokeRes.revocations[0].spender, FLAGGED_SPENDER.toLowerCase());
  assert.equal(revokeRes.revocations[0].data.slice(0, 10), "0x095ea7b3");

  const dayMs = 24 * 60 * 60 * 1000;
  const baseTs = 1_700_000_000_000;

  const notDue = evaluateInactivitySweepRule({
    account: ACCOUNT_ADDR,
    chainId: 8453,
    lastActivityAtMs: baseTs,
    nowMs: baseTs + 30 * dayMs,
    inactivityThresholdMs: 90 * dayMs,
    sweepDestination: DEST_ADDR,
    balances: [{ amountWei: "100000000000000000", chainId: 8453 }],
  });
  assert.equal(notDue.triggered, false);

  const due = evaluateInactivitySweepRule({
    account: ACCOUNT_ADDR,
    chainId: 8453,
    lastActivityAtMs: baseTs,
    nowMs: baseTs + 91 * dayMs,
    inactivityThresholdMs: 90 * dayMs,
    sweepDestination: DEST_ADDR,
    balances: [
      { amountWei: "100000000000000000", chainId: 8453 },
      { tokenAddress: USDC_BASE, amountWei: "2500000", chainId: 8453 },
    ],
  });
  assert.equal(due.triggered, true);
  assert.equal(due.sweepActions.length, 2);
  assert.equal(due.sweepActions[0].kind, "NATIVE_SWEEP");
  assert.equal(due.sweepActions[1].kind, "ERC20_SWEEP");
});

test("dexQuoteFetcher pairs fetched quotes with slippage floor and swap calldata", async () => {
  const quote = await fetchSwapQuoteAndCalldata({
    chainId: 8453,
    tokenIn: USDC_BASE,
    tokenOut: WETH_BASE,
    fee: 500,
    recipient: ACCOUNT_ADDR,
    amountInWei: "1000000",
    slippageBps: 50,
    maxAllowedSlippageBps: 200,
    quoteProviderFn: async () => ({
      source: "test_provider",
      expectedOutWei: "400000000000000",
    }),
  });

  assert.equal(quote.expectedOutWei, "400000000000000");
  assert.equal(quote.minOutWei, "398000000000000");
  assert.equal(quote.calldata.slice(0, 10), "0x04e45aaf");

  await assert.rejects(
    () =>
      fetchSwapQuoteAndCalldata({
        chainId: 8453,
        tokenIn: USDC_BASE,
        tokenOut: WETH_BASE,
        recipient: ACCOUNT_ADDR,
        amountInWei: "1000000",
        quoteEndpointUrl: "https://example.invalid/quote",
        fetchImpl: async () => ({ ok: false, status: 503 }),
      }),
    /status 503/
  );
});

test("crossChainProtocolBuilders constructs bridge and Aave V3 supply actions", () => {
  const bridge = buildCrossChainBridgeAction({
    sourceChainId: 8453,
    destinationChainId: 42161,
    bridgeContract: "0x4200000000000000000000000000000000000010",
    recipient: ACCOUNT_ADDR,
    amountWei: "250000000000000000",
  });
  assert.equal(bridge.kind, "BRIDGE");
  assert.equal(bridge.valueWei, "250000000000000000");
  assert.equal(bridge.data, "0x");

  const supply = buildAaveSupplyAction({
    chainId: 42161,
    poolAddress: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
    assetAddress: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",
    amountWei: "100000000",
    onBehalfOf: ACCOUNT_ADDR,
  });
  assert.equal(supply.kind, "SUPPLY");
  assert.equal(supply.protocol, "aave-v3");
  assert.equal(supply.data.slice(0, 10), "0x617ba037");
});
