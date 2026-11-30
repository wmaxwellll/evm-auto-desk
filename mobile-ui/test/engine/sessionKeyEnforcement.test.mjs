import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_EXECUTION_MODE,
  GAS_STRATEGY,
  resolveChainAccountMode,
  validateEip7702Authorization,
  buildHumanReadablePermissionSummary,
  enforceSessionPermission,
  planChainGasStrategy,
  evaluateLegSessionGuard,
} from "../../src/session/sessionKeyEnforcement.js";

test("rejects chain_id=0 wildcard authorization by default and enforces per-chain nonce & expiry", () => {
  const delegate = "0x1111111111111111111111111111111111111111";

  const wildcardBlocked = validateEip7702Authorization({
    authorization: { chainId: 0, nonce: 1, address: delegate, expiresAtMs: 50_000 },
    expectedChainId: 8453,
    expectedNonce: 1,
    nowMs: 10_000,
  });
  assert.equal(wildcardBlocked.valid, false);
  assert.ok(wildcardBlocked.reasons.includes("WILDCARD_CHAIN_ID_FORBIDDEN"));

  const validAuth = validateEip7702Authorization({
    authorization: { chainId: 8453, nonce: 4, address: delegate, expiresAtMs: 50_000 },
    expectedChainId: 8453,
    expectedNonce: 4,
    nowMs: 10_000,
  });
  assert.equal(validAuth.valid, true);
  assert.deepEqual(validAuth.reasons, []);

  const badNonce = validateEip7702Authorization({
    authorization: { chainId: 8453, nonce: 5, address: delegate, expiresAtMs: 50_000 },
    expectedChainId: 8453,
    expectedNonce: 4,
    nowMs: 10_000,
  });
  assert.equal(badNonce.valid, false);
  assert.ok(badNonce.reasons.includes("AUTH_NONCE_MISMATCH"));
});

test("enforces target, selector, token, time window, and spend cap on session keys", () => {
  const session = {
    allowedChains: [8453, 42161],
    allowedTargets: ["0x2626664c2603336e57b271c5c0b26f421741e481"],
    allowedSelectors: ["0x04e45aaf"],
    allowedTokens: ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"],
    spendCapWei: "1000",
    validFromMs: 1_000,
    validUntilMs: 90_000,
    revoked: false,
  };

  const okRes = enforceSessionPermission({
    session,
    spentSoFarWei: "400",
    nowMs: 5_000,
    intent: {
      chainId: 8453,
      to: "0x2626664C2603336e57B271C5C0b26F421741e481",
      data: "0x04e45aaf000000000000000000000000",
      token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      valueWei: "500",
    },
  });
  assert.equal(okRes.allowed, true);
  assert.equal(okRes.remainingCapWei, "600");

  const overCap = enforceSessionPermission({
    session,
    spentSoFarWei: "700",
    nowMs: 5_000,
    intent: {
      chainId: 8453,
      to: "0x2626664c2603336e57b271c5c0b26f421741e481",
      selector: "0x04e45aaf",
      valueWei: "400",
    },
  });
  assert.equal(overCap.allowed, false);
  assert.ok(overCap.reasons.includes("SESSION_SPEND_CAP_EXCEEDED"));

  const summary = buildHumanReadablePermissionSummary(session);
  assert.ok(summary.includes("8453, 42161"));
  assert.ok(summary.includes("Spend Cap: 1000 wei"));
});

test("resolves per-chain EIP-7702 vs ERC-4337 mode and plans paymaster/native gas fallback", () => {
  const mode7702 = resolveChainAccountMode({
    chainId: 8453,
    chainCapabilities: { 8453: { eip7702: true, erc4337: true } },
  });
  assert.equal(mode7702.mode, ACCOUNT_EXECUTION_MODE.EIP_7702);

  const mode4337 = resolveChainAccountMode({
    chainId: 42161,
    chainCapabilities: { 42161: { eip7702: false, erc4337: true } },
  });
  assert.equal(mode4337.mode, ACCOUNT_EXECUTION_MODE.ERC_4337);

  const sponsored = planChainGasStrategy({
    chainId: 8453,
    paymasterAvailable: true,
    paymasterSponsored: true,
  });
  assert.equal(sponsored.strategy, GAS_STRATEGY.PAYMASTER_SPONSORED);

  const nativeFallback = planChainGasStrategy({
    chainId: 42161,
    nativeBalanceWei: "500000",
    estimatedNativeGasWei: "200000",
    paymasterAvailable: true,
    paymasterSponsored: false,
  });
  assert.equal(nativeFallback.strategy, GAS_STRATEGY.NATIVE_GAS);
  assert.equal(nativeFallback.fallbackUsed, true);

  const noGas = planChainGasStrategy({
    chainId: 42161,
    nativeBalanceWei: "100",
    estimatedNativeGasWei: "200000",
    paymasterAvailable: false,
    paymasterSponsored: false,
  });
  assert.equal(noGas.ok, false);
  assert.equal(noGas.strategy, GAS_STRATEGY.FALLBACK_APPROVAL);
});

test("evaluateLegSessionGuard combines EIP-7702 auth, session permissions, and gas strategy", () => {
  const delegate = "0x2222222222222222222222222222222222222222";
  const session = {
    allowedChains: [8453],
    allowedTargets: ["0x2626664c2603336e57b271c5c0b26f421741e481"],
    allowedSelectors: ["0x04e45aaf"],
    spendCapWei: "2000",
    validFromMs: 1_000,
    validUntilMs: 90_000,
    revoked: false,
  };

  const pass = evaluateLegSessionGuard({
    chainId: 8453,
    nowMs: 10_000,
    chainCapabilities: { 8453: { eip7702: true, erc4337: true } },
    authorization: { chainId: 8453, nonce: 2, address: delegate, expiresAtMs: 50_000 },
    expectedAuthNonce: 2,
    session,
    spentSoFarWei: "200",
    intent: {
      chainId: 8453,
      to: "0x2626664c2603336e57b271c5c0b26f421741e481",
      selector: "0x04e45aaf",
      valueWei: "500",
    },
    gasPlanInput: { paymasterAvailable: true, paymasterSponsored: true },
  });
  assert.equal(pass.allowed, true);
  assert.equal(pass.accountMode.mode, ACCOUNT_EXECUTION_MODE.EIP_7702);
  assert.equal(pass.gasStrategy.strategy, GAS_STRATEGY.PAYMASTER_SPONSORED);

  const blocked = evaluateLegSessionGuard({
    chainId: 8453,
    nowMs: 10_000,
    chainCapabilities: { 8453: { eip7702: true, erc4337: true } },
    authorization: { chainId: 0, nonce: 2, address: delegate, expiresAtMs: 50_000 },
    expectedAuthNonce: 2,
    session: { ...session, revoked: true },
    intent: {
      chainId: 8453,
      to: "0x2626664c2603336e57b271c5c0b26f421741e481",
      selector: "0x04e45aaf",
      valueWei: "500",
    },
    gasPlanInput: { nativeBalanceWei: "0", estimatedNativeGasWei: "1000" },
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reasons.includes("WILDCARD_CHAIN_ID_FORBIDDEN"));
  assert.ok(blocked.reasons.includes("SESSION_REVOKED"));
  assert.ok(blocked.reasons.includes("INSUFFICIENT_NATIVE_GAS_AND_NO_SPONSORSHIP"));
});
