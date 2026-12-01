function toHexQuantity(val) {
  if (val === null || val === undefined || val === "") return "0x0";
  if (typeof val === "string" && val.startsWith("0x")) return val;
  const big = BigInt(String(val));
  return "0x" + big.toString(16);
}

export async function simulateJsonRpcCall(
  rpcRequestFn,
  { from = null, to, data = "0x", valueWei = "0", blockTag = "latest", chainId = null } = {}
) {
  if (typeof rpcRequestFn !== "function") {
    return { ok: false, reverted: true, reason: "rpc_request_fn_missing", returnData: null };
  }
  if (!to || typeof to !== "string") {
    return { ok: false, reverted: true, reason: "missing_target_contract", returnData: null };
  }

  const txObj = {
    ...(from ? { from } : {}),
    to,
    data: data || "0x",
    value: toHexQuantity(valueWei),
  };

  try {
    const returnData = await rpcRequestFn({
      method: "eth_call",
      params: [txObj, blockTag],
      chainId,
    });
    return {
      ok: true,
      reverted: false,
      reason: "eth_call_ok",
      returnData: returnData ?? "0x",
    };
  } catch (err) {
    const revertData =
      err?.data ?? err?.cause?.data ?? err?.error?.data ?? null;
    const reason =
      err?.shortMessage ||
      err?.reason ||
      err?.error?.message ||
      err?.message ||
      "eth_call_reverted";
    return {
      ok: false,
      reverted: true,
      revertReason: reason,
      reason,
      returnData: revertData,
    };
  }
}

export async function fetchJsonRpcGasGwei(rpcRequestFn, { chainId = null } = {}) {
  if (typeof rpcRequestFn !== "function") {
    return { ok: false, gasGwei: null, reason: "rpc_request_fn_missing" };
  }
  try {
    const hexGas = await rpcRequestFn({
      method: "eth_gasPrice",
      params: [],
      chainId,
    });
    const wei = BigInt(String(hexGas));
    const gwei = Number(wei) / 1e9;
    return { ok: true, gasGwei: gwei, wei: wei.toString(), reason: "eth_gasPrice_ok" };
  } catch (err) {
    return {
      ok: false,
      gasGwei: null,
      reason: err?.shortMessage || err?.message || "eth_gasPrice_failed",
    };
  }
}

export async function pollJsonRpcReceipt(
  rpcRequestFn,
  txHash,
  {
    chainId = null,
    maxAttempts = 10,
    pollIntervalMs = 250,
    sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}
) {
  if (typeof rpcRequestFn !== "function") {
    return { settled: false, status: "error", receipt: null, reason: "rpc_request_fn_missing" };
  }
  if (!txHash || typeof txHash !== "string") {
    return { settled: false, status: "error", receipt: null, reason: "missing_tx_hash" };
  }

  const attemptsLimit = Math.max(1, Number(maxAttempts) || 1);
  for (let attempt = 1; attempt <= attemptsLimit; attempt++) {
    const receipt = await rpcRequestFn({
      method: "eth_getTransactionReceipt",
      params: [txHash],
      chainId,
    });

    if (receipt && typeof receipt === "object") {
      const rawStatus = receipt.status;
      const succeeded =
        rawStatus === "0x1" || rawStatus === 1 || rawStatus === true || rawStatus === undefined;
      return {
        settled: true,
        status: succeeded ? "settled" : "reverted",
        receipt,
        attempts: attempt,
        reason: succeeded ? "receipt_confirmed" : "receipt_reverted",
      };
    }

    if (attempt < attemptsLimit && typeof sleepFn === "function") {
      await sleepFn(Math.max(0, Number(pollIntervalMs) || 0));
    }
  }

  return {
    settled: false,
    status: "pending",
    receipt: null,
    attempts: attemptsLimit,
    reason: "receipt_polling_timeout",
  };
}

export async function enforceJsonRpcFeeCeiling(
  rpcRequestFn,
  { chainId = null, maxGasGwei = null } = {}
) {
  const ceiling =
    maxGasGwei === null || maxGasGwei === undefined || maxGasGwei === ""
      ? null
      : Number(maxGasGwei);

  if (ceiling === null) {
    return {
      ok: true,
      withinCeiling: true,
      gasGwei: null,
      maxGasGwei: null,
      reason: "no_gas_ceiling_configured",
    };
  }

  if (!Number.isFinite(ceiling) || ceiling <= 0) {
    return {
      ok: false,
      withinCeiling: false,
      gasGwei: null,
      maxGasGwei: ceiling,
      reason: "invalid_gas_ceiling",
    };
  }

  const gasRes = await fetchJsonRpcGasGwei(rpcRequestFn, { chainId });
  if (!gasRes.ok || typeof gasRes.gasGwei !== "number" || !Number.isFinite(gasRes.gasGwei)) {
    return {
      ok: false,
      withinCeiling: false,
      gasGwei: null,
      maxGasGwei: ceiling,
      reason: gasRes.reason || "gas_price_unavailable",
    };
  }

  if (gasRes.gasGwei > ceiling) {
    return {
      ok: false,
      withinCeiling: false,
      gasGwei: gasRes.gasGwei,
      maxGasGwei: ceiling,
      reason: `gas_${gasRes.gasGwei}_gwei_exceeds_ceiling_${ceiling}_gwei`,
    };
  }

  return {
    ok: true,
    withinCeiling: true,
    gasGwei: gasRes.gasGwei,
    maxGasGwei: ceiling,
    reason: `gas_${gasRes.gasGwei}_gwei_within_ceiling_${ceiling}_gwei`,
  };
}

export async function broadcastJsonRpcRawTransaction(
  rpcRequestFn,
  signedTxHex,
  { chainId = null, enforceMaxGasGwei = null } = {}
) {
  if (typeof signedTxHex !== "string" || !/^0x[0-9a-fA-F]{2,}$/.test(signedTxHex.trim())) {
    return {
      ok: false,
      txHash: null,
      reason: "invalid_signed_raw_tx",
    };
  }

  if (enforceMaxGasGwei !== null && enforceMaxGasGwei !== undefined) {
    const feeCheck = await enforceJsonRpcFeeCeiling(rpcRequestFn, {
      chainId,
      maxGasGwei: enforceMaxGasGwei,
    });
    if (!feeCheck.ok || !feeCheck.withinCeiling) {
      return {
        ok: false,
        txHash: null,
        reason: feeCheck.reason || "fee_ceiling_blocked",
        feeCheck,
      };
    }
  }

  if (typeof rpcRequestFn !== "function") {
    return {
      ok: false,
      txHash: null,
      reason: "rpc_request_fn_missing",
    };
  }

  try {
    const cleanHex = signedTxHex.trim();
    const txHash = await rpcRequestFn({
      method: "eth_sendRawTransaction",
      params: [cleanHex],
      chainId,
    });

    if (typeof txHash !== "string" || !txHash.startsWith("0x")) {
      return {
        ok: false,
        txHash: null,
        reason: "invalid_tx_hash_response",
      };
    }

    return {
      ok: true,
      txHash,
      reason: "eth_sendRawTransaction_ok",
    };
  } catch (err) {
    return {
      ok: false,
      txHash: null,
      reason:
        err?.shortMessage ||
        err?.reason ||
        err?.error?.message ||
        err?.message ||
        "eth_sendRawTransaction_failed",
    };
  }
}
