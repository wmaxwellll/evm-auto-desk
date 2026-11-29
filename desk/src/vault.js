import { ethers } from "ethers";
import { config } from "./config.js";

const VAULT_ABI = [
  "function owner() view returns (address)",
  "function maxPositionBps() view returns (uint256)",
  "function setMaxPositionBps(uint256 _bps) external"
];

export function createVaultClient() {
  if (!config.rpcUrl || !config.vaultAddress) {
    throw new Error("Missing RPC_URL or VAULT_ADDRESS in desk/.env");
  }
  const provider = new ethers.JsonRpcProvider(config.rpcUrl);
  const signer = config.privateKey ? new ethers.Wallet(config.privateKey, provider) : null;
  const contract = new ethers.Contract(config.vaultAddress, VAULT_ABI, signer || provider);
  return { provider, signer, contract };
}
