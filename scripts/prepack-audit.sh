#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="${1:-$HOME/evm-auto-desk}"
cd "$ROOT_DIR"

echo "=== evm-auto-desk Pre-Packaging Security Audit ==="
echo "Target: $ROOT_DIR"

FAIL=0

echo ""
echo "[1/4] Checking for 64-character hex private key literals..."
HEX_MATCHES=$(grep -rnE --exclude-dir={.git,node_modules,test,tests,__tests__,dist,build,out,cache} \
  --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.ts' --include='*.mts' --include='*.cts' \
  --include='*.json' --include='*.xml' --include='*.gradle' --include='*.kt' --include='*.java' \
  '\b(0x)?[0-9a-fA-F]{64}\b' . || true)
if [ -n "$HEX_MATCHES" ]; then
  echo "WARN: Found 64-hex strings (verify hashes/constants vs private keys):"
  echo "$HEX_MATCHES"
  FAIL=1
else
  echo "PASS: No 64-character hex literals found."
fi

echo ""
echo "[2/4] Checking for mnemonic, seed phrase, and raw privateKey assignments..."
SECRET_MATCHES=$(grep -rniE --exclude-dir={.git,node_modules,test,tests,__tests__,dist,build,out,cache} \
  --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.ts' --include='*.mts' --include='*.cts' \
  --include='*.json' --include='*.xml' --include='*.gradle' --include='*.kt' --include='*.java' \
  '(private[_-]?key|seed[_-]?phrase|mnemonic|recoverFromMnemonic|fromMnemonic|Wallet\.fromPhrase)\s*[:=]' . || true)
if [ -n "$SECRET_MATCHES" ]; then
  echo "WARN: Found secret/key assignment patterns (verify non-custodial/no raw key storage):"
  echo "$SECRET_MATCHES"
  FAIL=1
else
  echo "PASS: No mnemonic or raw privateKey assignment patterns found."
fi

echo ""
echo "[3/4] Checking for non-local cleartext http:// endpoints..."
HTTP_MATCHES=$(grep -rnE --exclude-dir={.git,node_modules,test,tests,__tests__,dist,build,out,cache} \
  --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.ts' --include='*.mts' --include='*.cts' \
  --include='*.json' --include='*.xml' --include='*.gradle' --include='*.kt' --include='*.java' \
  'http://[^"'\''[:space:]>)]+' . | grep -vE 'http://(localhost|127\.0\.0\.1|10\.0\.2\.2)([:/"'\'']|$)' || true)
if [ -n "$HTTP_MATCHES" ]; then
  echo "WARN: Found non-local cleartext http:// URLs:"
  echo "$HTTP_MATCHES"
  FAIL=1
else
  echo "PASS: No non-local cleartext http:// URLs found."
fi

echo ""
echo "[4/4] Checking guard and runner modules for fail-closed fallback routing..."
GUARD_FILES=$(find . -path '*/node_modules' -prune -o -path '*/.git' -prune -o -path '*/test' -prune -o \
  \( -name '*Guard*.js' -o -name '*guard*.js' -o -name '*Executor*.js' -o -name '*executor*.js' \) -print)

MISSING_FAIL_CLOSED=0
for f in $GUARD_FILES; do
  if ! grep -qE 'enqueueFallbackItem|routedToFallback|fallbackQueue|FALLBACK_QUEUE|failClosed|fail_closed|blocked|allow' "$f"; then
    echo "WARN: $f lacks explicit fallback / policy-gate marker."
    MISSING_FAIL_CLOSED=1
  fi
done

if [ "$MISSING_FAIL_CLOSED" -eq 0 ]; then
  echo "PASS: Guard/executor modules include fallback or policy-gate markers."
else
  FAIL=1
fi

echo ""
if [ "$FAIL" -ne 0 ]; then
  echo "AUDIT COMPLETE WITH WARNINGS — review findings above before Android packaging."
  exit 1
else
  echo "AUDIT PASSED — ready for Android packaging checks."
fi
