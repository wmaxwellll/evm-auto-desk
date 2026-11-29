import { config } from "./config.js";
import { createVaultClient } from "./vault.js";
import { calcMaxAllocationWei } from "./risk.js";
import { startStatusServer } from "./server.js";

let state = {
  healthy: false,
  lastTick: null,
  vaultOwner: null,
  maxPositionBps: 800,
  maxAllocationWei: "0",
  error: null
};

startStatusServer(() => state);

async function tick() {
  try {
    const { provider, signer, contract } = createVaultClient();
    const [owner, bps] = await Promise.all([
      contract.owner(),
      contract.maxPositionBps()
    ]);
    const targetAddr = signer ? await signer.getAddress() : owner;
    const balWei = await provider.getBalance(targetAddr);
    const capWei = calcMaxAllocationWei(balWei, Number(bps) / 10000);

    state = {
      healthy: true,
      lastTick: new Date().toISOString(),
      vaultOwner: owner,
      maxPositionBps: Number(bps),
      maxAllocationWei: capWei.toString(),
      error: null
    };
  } catch (err) {
    state = {
      ...state,
      healthy: false,
      lastTick: new Date().toISOString(),
      error: err.message
    };
  }
}

tick();
setInterval(tick, config.pollIntervalMs);
