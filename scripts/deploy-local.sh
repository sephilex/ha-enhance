#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

DRY_RUN=0
SKIP_BUILD=0

usage() {
  cat <<'EOF'
Usage: scripts/deploy-local.sh [--dry-run] [--skip-build] [--help]

Builds the HA Enhance production bundle (unless --skip-build) and syncs
custom_components/ha_enhance/ to your local Home Assistant instance using
variables loaded from deploy.env (or $DEPLOY_ENV_FILE).

Options:
  --dry-run     Print rsync operations without modifying the target
  --skip-build  Skip running `pnpm --dir frontend run build:ha`
  --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

ENV_FILE="${DEPLOY_ENV_FILE:-${REPO_ROOT}/deploy.env}"
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "Error: deployment env file not found at '${ENV_FILE}'." >&2
  echo "Copy 'deploy.env.example' to 'deploy.env' and configure your local target." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

reject_placeholder() {
  local name="$1"
  local value="$2"
  if [[ -z "${value}" ]]; then
    echo "Error: ${name} must be set in '${ENV_FILE}'." >&2
    exit 1
  fi
  if [[ "${value}" == *"/path/to/"* || "${value}" == "192.0.2.10" || "${value}" == *"change-me"* ]]; then
    echo "Error: ${name} still contains a placeholder value ('${value}'). Update '${ENV_FILE}'." >&2
    exit 1
  fi
}

validate_target_dir() {
  local name="$1"
  local raw="$2"
  local normalized="${raw}"
  while [[ "${normalized}" == */ && "${normalized}" != "/" ]]; do
    normalized="${normalized%/}"
  done
  local target_base
  local parent_base
  target_base="$(basename "${normalized}")"
  parent_base="$(basename "$(dirname "${normalized}")")"
  if [[ "${target_base}" != "ha_enhance" || "${parent_base}" != "custom_components" ]]; then
    echo "Error: ${name} ('${raw}') must end with 'custom_components/ha_enhance' (refusing rsync --delete on unexpected target path)." >&2
    exit 1
  fi
}

HA_DEPLOY_MODE="${HA_DEPLOY_MODE:-}"
if [[ "${HA_DEPLOY_MODE}" != "mount" && "${HA_DEPLOY_MODE}" != "ssh" ]]; then
  echo "Error: HA_DEPLOY_MODE must be 'mount' or 'ssh' (got '${HA_DEPLOY_MODE}')." >&2
  exit 1
fi

if [[ "${HA_DEPLOY_MODE}" == "mount" ]]; then
  reject_placeholder "HA_TARGET_DIR" "${HA_TARGET_DIR:-}"
  validate_target_dir "HA_TARGET_DIR" "${HA_TARGET_DIR}"
  TARGET_PARENT="$(dirname "${HA_TARGET_DIR%/}")"
  if [[ ! -d "${TARGET_PARENT}" ]]; then
    echo "Error: target parent directory '${TARGET_PARENT}' does not exist or is not mounted." >&2
    exit 1
  fi
else
  reject_placeholder "HA_SSH_HOST" "${HA_SSH_HOST:-}"
  reject_placeholder "HA_SSH_USER" "${HA_SSH_USER:-}"
  reject_placeholder "HA_SSH_TARGET_DIR" "${HA_SSH_TARGET_DIR:-}"
  validate_target_dir "HA_SSH_TARGET_DIR" "${HA_SSH_TARGET_DIR}"
fi

if [[ "${SKIP_BUILD}" -eq 0 ]]; then
  echo "Building HA Enhance production bundle..."
  pnpm --dir "${REPO_ROOT}/frontend" run build:ha
fi

SRC_DIR="${REPO_ROOT}/custom_components/ha_enhance"
WWW_DIR="${SRC_DIR}/www"
if [[ ! -f "${WWW_DIR}/index.html" || ! -f "${WWW_DIR}/panel-launcher.js" ]]; then
  echo "Error: expected built HA bundle (index.html and panel-launcher.js) in '${WWW_DIR}'." >&2
  exit 1
fi
if [[ -d "${WWW_DIR}/demo" ]]; then
  echo "Error: forbidden 'demo/' directory found in '${WWW_DIR}'." >&2
  exit 1
fi

RSYNC_ARGS=(
  -rlptD
  --delete
  --exclude "__pycache__/"
  --exclude "*.pyc"
  --exclude ".DS_Store"
)

if [[ "${DRY_RUN}" -eq 1 ]]; then
  RSYNC_ARGS+=(--dry-run --itemize-changes)
fi

if [[ "${HA_DEPLOY_MODE}" == "mount" ]]; then
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    mkdir -p "${HA_TARGET_DIR}"
  fi
  echo "Syncing '${SRC_DIR}/' -> '${HA_TARGET_DIR%/}/' (mount mode)..."
  rsync "${RSYNC_ARGS[@]}" "${SRC_DIR}/" "${HA_TARGET_DIR%/}/"
else
  SSH_DEST="${HA_SSH_USER}@${HA_SSH_HOST}:${HA_SSH_TARGET_DIR%/}/"
  echo "Syncing '${SRC_DIR}/' -> '${SSH_DEST}' (ssh mode)..."
  rsync "${RSYNC_ARGS[@]}" -e ssh "${SRC_DIR}/" "${SSH_DEST}"
fi

echo "Done."
