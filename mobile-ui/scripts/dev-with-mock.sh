#!/usr/bin/env bash
set -euo pipefail

ENGINE_DIR="${ENGINE_DIR:-$HOME/evm-auto-desk/engine-core}"
UI_DIR="${UI_DIR:-$HOME/evm-auto-desk/mobile-ui}"
STATUS_URL="${EXPO_PUBLIC_STATUS_URL:-http://127.0.0.1:8787/status}"
MOCK_LOG="${MOCK_LOG:-/tmp/evm-mock-orchestrator.log}"

MOCK_PID=""

cleanup() {
  local exit_code=$?
  if [[ -n "${MOCK_PID}" ]] && kill -0 "${MOCK_PID}" 2>/dev/null; then
    kill "${MOCK_PID}" 2>/dev/null || true
    wait "${MOCK_PID}" 2>/dev/null || true
  fi
  exit "${exit_code}"
}

trap cleanup INT TERM EXIT

cd "${ENGINE_DIR}"
node scripts/mock-orchestrator.mjs >"${MOCK_LOG}" 2>&1 &
MOCK_PID=$!

READY=0
for _ in $(seq 1 30); do
  if ! kill -0 "${MOCK_PID}" 2>/dev/null; then
    echo "ERROR: mock-orchestrator.mjs exited early. Log:"
    cat "${MOCK_LOG}" || true
    exit 1
  fi
  if node -e '
    const url = process.argv[1];
    fetch(url).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1));
  ' "${STATUS_URL}" 2>/dev/null; then
    READY=1
    break
  fi
  sleep 0.2
done

if [[ "${READY}" -ne 1 ]]; then
  echo "ERROR: mock-orchestrator did not become ready at ${STATUS_URL}. Log:"
  cat "${MOCK_LOG}" || true
  exit 1
fi

echo "Mock orchestrator ready (PID ${MOCK_PID}). Logs: ${MOCK_LOG}"
cd "${UI_DIR}"
exec npx expo start "$@"
