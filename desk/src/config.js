import "dotenv/config";

export const config = {
  rpcUrl: process.env.RPC_URL || "",
  vaultAddress: process.env.VAULT_ADDRESS || "",
  privateKey: process.env.PRIVATE_KEY || "",
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 15000),
  statusPort: Number(process.env.STATUS_PORT || 8787),
  risk: {
    maxSlotFraction: 0.08,
    stopLossPct: -0.06,
    trailingTakeProfitPct: 0.12
  }
};
