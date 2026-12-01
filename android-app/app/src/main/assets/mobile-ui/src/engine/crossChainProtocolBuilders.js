const HEX_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_CALLDATA_RE = /^0x[0-9a-fA-F]*$/;

function assertAddress(addr, label) {
  if (typeof addr !== "string" || !HEX_ADDR_RE.test(addr.trim())) {
    throw new Error(`Invalid ${label}: ${String(addr)}`);
  }
  return addr.trim();
}

function encodeAddressWord(addr, label) {
  return assertAddress(addr, label).toLowerCase().slice(2).padStart(64, "0");
}

function encodeUintWord(value, label, maxBits = 256) {
  const n = BigInt(String(value ?? "0"));
  if (n < 0n) {
    throw new Error(`${label} cannot be negative`);
  }
  const maxVal = (1n << BigInt(maxBits)) - 1n;
  if (n > maxVal) {
    throw new Error(`${label} exceeds uint${maxBits}`);
  }
  return n.toString(16).padStart(64, "0");
}

export function buildCrossChainBridgeAction({
  sourceChainId,
  destinationChainId,
  bridgeContract,
  tokenAddress = null,
  recipient,
  amountWei,
  calldata = null,
} = {}) {
  const srcChain = Number(sourceChainId);
  const dstChain = Number(destinationChainId);
  if (!Number.isInteger(srcChain) || srcChain <= 0 || !Number.isInteger(dstChain) || dstChain <= 0) {
    throw new Error("sourceChainId and destinationChainId must be positive integers");
  }
  if (srcChain === dstChain) {
    throw new Error("destinationChainId must differ from sourceChainId for a bridge action");
  }

  const target = assertAddress(bridgeContract, "bridgeContract");
  const validRecipient = assertAddress(recipient, "recipient");
  const amountBig = BigInt(String(amountWei ?? "0"));
  if (amountBig <= 0n) {
    throw new Error("amountWei must be greater than 0");
  }

  const normalizedToken = tokenAddress ? assertAddress(tokenAddress, "tokenAddress") : null;
  const isNativeBridge = !normalizedToken;

  let txData = "0x";
  if (calldata !== null && calldata !== undefined) {
    if (typeof calldata !== "string" || !HEX_CALLDATA_RE.test(calldata.trim()) || calldata.trim().length % 2 !== 0) {
      throw new Error("Invalid bridge calldata hex string");
    }
    txData = calldata.trim();
  }

  return {
    kind: "BRIDGE",
    sourceChainId: srcChain,
    destinationChainId: dstChain,
    chainId: srcChain,
    to: target,
    recipient: validRecipient,
    tokenAddress: normalizedToken,
    amountWei: amountBig.toString(),
    valueWei: isNativeBridge ? amountBig.toString() : "0",
    data: txData,
  };
}

// Aave V3 Pool supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) -> selector 0x617ba037
export function buildAaveSupplyAction({
  chainId,
  poolAddress,
  assetAddress,
  amountWei,
  onBehalfOf,
  referralCode = 0,
} = {}) {
  const cid = Number(chainId);
  if (!Number.isInteger(cid) || cid <= 0) {
    throw new Error("chainId must be a positive integer");
  }

  const pool = assertAddress(poolAddress, "poolAddress");
  const asset = assertAddress(assetAddress, "assetAddress");
  const beneficiary = assertAddress(onBehalfOf, "onBehalfOf");
  const amountBig = BigInt(String(amountWei ?? "0"));
  if (amountBig <= 0n) {
    throw new Error("amountWei must be greater than 0");
  }

  const assetWord = encodeAddressWord(asset, "assetAddress");
  const amountWord = encodeUintWord(amountBig, "amountWei", 256);
  const onBehalfOfWord = encodeAddressWord(beneficiary, "onBehalfOf");
  const referralWord = encodeUintWord(referralCode, "referralCode", 16);

  return {
    kind: "SUPPLY",
    protocol: "aave-v3",
    chainId: cid,
    to: pool,
    assetAddress: asset,
    onBehalfOf: beneficiary,
    amountWei: amountBig.toString(),
    valueWei: "0",
    data: `0x617ba037${assetWord}${amountWord}${onBehalfOfWord}${referralWord}`,
  };
}
