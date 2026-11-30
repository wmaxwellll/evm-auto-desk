const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function assertAddress(addr, label = "address") {
  if (typeof addr !== "string" || !HEX_ADDR_RE.test(addr.trim())) {
    throw new Error(`Invalid ${label}: ${String(addr)}`);
  }
  return addr.trim().toLowerCase().slice(2).padStart(64, "0");
}

function assertNonNegativeBigInt(value, label = "amount") {
  const n = BigInt(String(value ?? "0"));
  if (n < 0n) {
    throw new Error(`${label} cannot be negative`);
  }
  return n;
}

function encodeUint256Word(value) {
  const n = assertNonNegativeBigInt(value, "uint256");
  const hex = n.toString(16);
  if (hex.length > 64) {
    throw new Error("uint256 overflow");
  }
  return hex.padStart(64, "0");
}

function encodeUint24Word(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 0xffffff) {
    throw new Error(`Invalid uint24 value: ${String(value)}`);
  }
  return num.toString(16).padStart(64, "0");
}

function encodeUint160Word(value) {
  const n = assertNonNegativeBigInt(value, "uint160");
  const max160 = (1n << 160n) - 1n;
  if (n > max160) {
    throw new Error("uint160 overflow");
  }
  return n.toString(16).padStart(64, "0");
}

export function computeMinimumOutWei({ expectedOutWei, slippageBps = 50, maxAllowedSlippageBps = 500 } = {}) {
  const expectedWei = assertNonNegativeBigInt(expectedOutWei, "expectedOutWei");
  const bps = Number(slippageBps);
  const maxBps = Number(maxAllowedSlippageBps);

  if (!Number.isFinite(bps) || bps < 0 || bps >= 10_000) {
    throw new Error(`Invalid slippageBps: ${String(slippageBps)}`);
  }
  if (!Number.isFinite(maxBps) || maxBps < 0 || maxBps >= 10_000) {
    throw new Error(`Invalid maxAllowedSlippageBps: ${String(maxAllowedSlippageBps)}`);
  }
  if (bps > maxBps) {
    throw new Error(`Slippage ${bps} bps exceeds maxAllowedSlippageBps (${maxBps} bps)`);
  }

  const bpsBig = BigInt(Math.round(bps));
  const minOutWei = (expectedWei * (10_000n - bpsBig)) / 10_000n;
  return minOutWei.toString();
}

// ERC-20 approve(address spender, uint256 amount) -> selector 0x095ea7b3
export function encodeErc20ApproveCalldata({ spender, amountWei }) {
  const spenderWord = assertAddress(spender, "spender");
  const amountWord = encodeUint256Word(amountWei);
  return `0x095ea7b3${spenderWord}${amountWord}`;
}

// Uniswap V3-style exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) -> selector 0x04e45aaf
export function encodeExactInputSingleCalldata({
  tokenIn,
  tokenOut,
  fee = 3000,
  recipient,
  amountInWei,
  expectedOutWei,
  slippageBps = 50,
  maxAllowedSlippageBps = 500,
  sqrtPriceLimitX96 = "0",
}) {
  const tokenInWord = assertAddress(tokenIn, "tokenIn");
  const tokenOutWord = assertAddress(tokenOut, "tokenOut");
  const feeWord = encodeUint24Word(fee);
  const recipientWord = assertAddress(recipient, "recipient");
  const amountInWord = encodeUint256Word(amountInWei);
  const minOutWei = computeMinimumOutWei({
    expectedOutWei,
    slippageBps,
    maxAllowedSlippageBps,
  });
  const amountOutMinWord = encodeUint256Word(minOutWei);
  const sqrtPriceLimitWord = encodeUint160Word(sqrtPriceLimitX96);

  return {
    minOutWei,
    calldata: `0x04e45aaf${tokenInWord}${tokenOutWord}${feeWord}${recipientWord}${amountInWord}${amountOutMinWord}${sqrtPriceLimitWord}`,
  };
}
