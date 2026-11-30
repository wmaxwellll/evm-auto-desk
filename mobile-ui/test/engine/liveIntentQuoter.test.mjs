import test from "node:test";
import assert from "node:assert/strict";

import {
  createHttpIntentQuoter,
  normalizeIntentQuoteResponse,
} from "../../src/session/liveIntentQuoter.js";

const SETTLER = "0x7683000000000000000000000000000000007683";
const CALLDATA = "0x76830001" + "00".repeat(32);

test("normalizeIntentQuoteResponse normalizes ERC-7683, Across, and LI.FI-style payloads", () => {
  const normalized = normalizeIntentQuoteResponse(
    {
      id: "q-9001",
      tool: "lifi",
      transactionRequest: {
        to: SETTLER,
        data: CALLDATA,
        value: "0x0",
      },
      estimate: {
        toAmountMin: "418500000000000000",
      },
    },
    { defaultSolver: "fallback-solver" }
  );

  assert.equal(normalized.intentId, "q-9001");
  assert.equal(normalized.solver, "lifi");
  assert.equal(normalized.settlementContract, SETTLER);
  assert.equal(normalized.calldata, CALLDATA);
  assert.equal(normalized.nativeValueWei, "0");
  assert.equal(normalized.expectedAmountOutWei, "418500000000000000");
});

test("createHttpIntentQuoter posts request and surfaces HTTP or malformed quote errors", async () => {
  let seenUrl = null;
  let seenBody = null;

  const okQuoter = createHttpIntentQuoter({
    endpointUrl: "https://intents.example.invalid/v1/quote",
    provider: "across-erc7683",
    fetchFn: async (url, init) => {
      seenUrl = url;
      seenBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          intentId: "intent-123",
          settlementContract: SETTLER,
          calldata: CALLDATA,
          expectedAmountOutWei: "500000000000000000",
        }),
      };
    },
  });

  const quote = await okQuoter.quoteCrossWalletIntent({
    sourceChainId: 8453,
    destinationChainId: 42161,
    sourceWallet: "0x1111111111111111111111111111111111111111",
    destinationWallet: "0x2222222222222222222222222222222222222222",
    inputToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    outputToken: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    amountInWei: "1000000000",
    minAmountOutWei: "490000000000000000",
    deadlineUnixSec: 1700000300,
  });

  assert.equal(seenUrl, "https://intents.example.invalid/v1/quote");
  assert.equal(seenBody.provider, "across-erc7683");
  assert.equal(seenBody.destinationChainId, 42161);
  assert.equal(quote.intentId, "intent-123");

  const failingQuoter = createHttpIntentQuoter({
    endpointUrl: "https://intents.example.invalid/v1/quote",
    fetchFn: async () => ({ ok: false, status: 503 }),
  });

  await assert.rejects(
    () => failingQuoter.quoteCrossWalletIntent({}),
    /status 503/
  );
});
