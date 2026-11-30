// Minimal Keccak-256 + ABI encoder for standard EVM calls in React Native / Node.
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x000000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x0000000000008002n, 0x0000000000000080n, 0x000000000000800an, 0x000000008000000an,
  0x0000000080008081n, 0x0000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const MASK64 = (1n << 64n) - 1n;

function rotl64(x, n) {
  const s = BigInt(n);
  return ((x << s) & MASK64) | (x >> (64n - s));
}

export function keccak256Hex(input) {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);

  const rate = 136;
  const state = new Array(25).fill(0n);

  const paddedLen = Math.ceil((bytes.length + 1) / rate) * rate;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x01;
  padded[paddedLen - 1] |= 0x80;

  for (let offset = 0; offset < paddedLen; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) {
        lane |= BigInt(padded[offset + i * 8 + b]) << BigInt(b * 8);
      }
      state[i] ^= lane;
    }

    for (let round = 0; round < 24; round++) {
      const C = new Array(5).fill(0n);
      for (let x = 0; x < 5; x++) {
        C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
      }
      const D = new Array(5).fill(0n);
      for (let x = 0; x < 5; x++) {
        D[x] = C[(x + 4) % 5] ^ rotl64(C[(x + 1) % 5], 1);
      }
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) {
          state[y * 5 + x] ^= D[x];
        }
      }

      const B = new Array(25).fill(0n);
      let x = 1;
      let y = 0;
      let current = state[y * 5 + x];
      for (let t = 0; t < 24; t++) {
        const nextX = y;
        const nextY = (2 * x + 3 * y) % 5;
        B[nextY * 5 + nextX] = rotl64(current, ROTC[t]);
        current = state[nextY * 5 + nextX];
        x = nextX;
        y = nextY;
      }
      B[0] = state[0];

      for (let j = 0; j < 5; j++) {
        const row = j * 5;
        for (let i = 0; i < 5; i++) {
          state[row + i] = B[row + i] ^ ((~B[row + ((i + 1) % 5)]) & B[row + ((i + 2) % 5)]);
        }
      }

      state[0] ^= RC[round];
    }
  }

  let hex = "0x";
  for (let i = 0; i < 32; i++) {
    const lane = state[Math.floor(i / 8)];
    const byte = Number((lane >> BigInt((i % 8) * 8)) & 0xffn);
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function functionSelector(signature) {
  return keccak256Hex(signature).slice(0, 10);
}

export function normalizeAddress(addr) {
  if (!addr || typeof addr !== "string") {
    throw new Error("Invalid EVM address");
  }
  const clean = addr.trim().toLowerCase();
  const hex = clean.startsWith("0x") ? clean.slice(2) : clean;
  if (!/^[0-9a-f]{40}$/.test(hex)) {
    throw new Error(`Malformed EVM address: ${addr}`);
  }
  return `0x${hex}`;
}

export function encodeAddressWord(addr) {
  const normalized = normalizeAddress(addr).slice(2);
  return normalized.padStart(64, "0");
}

export function encodeUint256Word(value) {
  const bn = BigInt(value ?? 0);
  if (bn < 0n) {
    throw new Error("uint256 cannot be negative");
  }
  const hex = bn.toString(16);
  if (hex.length > 64) {
    throw new Error("uint256 exceeds 256 bits");
  }
  return hex.padStart(64, "0");
}

export function encodeApproveCalldata(spender, amountWei) {
  const selector = functionSelector("approve(address,uint256)");
  return `${selector}${encodeAddressWord(spender)}${encodeUint256Word(amountWei)}`;
}

export function encodeTransferCalldata(recipient, amountWei) {
  const selector = functionSelector("transfer(address,uint256)");
  return `${selector}${encodeAddressWord(recipient)}${encodeUint256Word(amountWei)}`;
}

export function encodeDepositCalldata() {
  return functionSelector("deposit()");
}

export function buildActionCalls({ actionType, plan, fallbackTarget }) {
  const target = normalizeAddress(plan?.targetContract ?? fallbackTarget);
  const amountWei = BigInt(plan?.amountWei ?? "0");
  const normalizedAction = String(actionType || "SWAP").toUpperCase();

  if (plan?.calldata && plan.calldata !== "0x") {
    return [
      {
        to: target,
        valueWei: normalizedAction === "WRAP_ETH" ? amountWei.toString() : "0",
        data: plan.calldata,
        description: `${normalizedAction} custom calldata`,
      },
    ];
  }

  if (normalizedAction === "REVOKE_APPROVAL") {
    const spender = normalizeAddress(plan?.spender ?? target);
    const tokenAddr = normalizeAddress(plan?.tokenAddress ?? target);
    return [
      {
        to: tokenAddr,
        valueWei: "0",
        data: encodeApproveCalldata(spender, 0n),
        description: `Revoke allowance for spender ${spender}`,
      },
    ];
  }

  if (normalizedAction === "APPROVE") {
    const spender = normalizeAddress(plan?.spender ?? target);
    return [
      {
        to: normalizeAddress(plan?.tokenAddress ?? target),
        valueWei: "0",
        data: encodeApproveCalldata(spender, amountWei),
        description: `Approve ${spender} for ${amountWei.toString()} wei`,
      },
    ];
  }

  if (
    normalizedAction === "TRANSFER" ||
    normalizedAction === "BRIDGE" ||
    normalizedAction === "TRAILING_STOP_EXIT"
  ) {
    if (plan?.tokenAddress) {
      const recipient = normalizeAddress(plan?.recipient ?? target);
      return [
        {
          to: normalizeAddress(plan.tokenAddress),
          valueWei: "0",
          data: encodeTransferCalldata(recipient, amountWei),
          description: `${normalizedAction} ${amountWei.toString()} token units to ${recipient}`,
        },
      ];
    }
    return [
      {
        to: normalizeAddress(plan?.recipient ?? target),
        valueWei: amountWei.toString(),
        data: "0x",
        description: `${normalizedAction} leg of ${amountWei.toString()} wei`,
      },
    ];
  }

  return [
    {
      to: target,
      valueWei: amountWei > 0n ? amountWei.toString() : "0",
      data: encodeDepositCalldata(),
      description: `${normalizedAction} encoded deposit/swap call on ${target}`,
    },
  ];
}
