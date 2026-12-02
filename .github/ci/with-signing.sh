#!/usr/bin/env bash
# Expose one signing value from the Convex environment to the command that needs it.
# Auto-generates and persists EXACT_UPDATE_SEED / ANDROID_APK_SIGNING on first run so repos
# only ever need CONVEX_DEPLOY_KEY (prod) and CONVEX_DEPLOY_KEY_PREVIEW (PR preview).
set -euo pipefail
name=${1:?Expected a signing variable name}
shift
case "$name" in EXACT_UPDATE_SEED|ANDROID_APK_SIGNING) ;; *) exit 2 ;; esac

source "$(dirname "${BASH_SOURCE[0]}")/convex-env.sh"
value=$(convex_env get "$name")
if [[ -z "$value" ]]; then
  if [[ "$name" == EXACT_UPDATE_SEED ]]; then
    value=$(openssl rand -base64 32 | tr -d '\n')
    printf '%s' "$value" | convex_env set "$name"
  else
    dir=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-ks.XXXXXX")
    trap 'rm -rf "$dir"' EXIT
    pw=$(openssl rand -hex 16)
    [[ "${GITHUB_ACTIONS:-}" != true ]] || printf '::add-mask::%s\n' "$pw"
    cn="Disposabl"
    [[ -n "${PR_NUMBER:-}" ]] && cn="Disposabl PR $PR_NUMBER"
    keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$dir/key.p12" \
      -storepass "$pw" -keypass "$pw" -alias android -keyalg RSA -keysize 2048 \
      -dname "CN=$cn" -validity 10000 >/dev/null 2>&1
    ks=$(base64 -w0 "$dir/key.p12" 2>/dev/null || base64 < "$dir/key.p12" | tr -d '\n')
    rm -rf "$dir"
    trap - EXIT
    value=$(jq -cn --arg password "$pw" --arg keystore "$ks" '{password: $password, keystore: $keystore}')
    printf '%s' "$value" | convex_env set "$name"
  fi
fi

if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  masked=${value//%/%25}
  masked=${masked//$'\r'/%0D}
  masked=${masked//$'\n'/%0A}
  printf '::add-mask::%s\n' "$masked"
fi

unset CONVEX_DEPLOY_KEY CONVEX_SELF_HOSTED_ADMIN_KEY CONVEX_SELF_HOSTED_URL
export "$name=$value"
if (( $# > 0 )); then
  exec "$@"
fi
