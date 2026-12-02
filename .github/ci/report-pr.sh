#!/usr/bin/env bash
# Reports PR preview deployment status (building / done / error) for all platforms in parallel via GitHub OIDC.
set -euo pipefail

endpoint="${REPORT_ORIGIN:?}/github/deployments"
token=$(curl --silent --show-error --fail --max-time 10 --get \
  -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  --data-urlencode "audience=https://www.disposabl.dev/github/deployments" "$ACTIONS_ID_TOKEN_REQUEST_URL" | jq -er .value)
printf '::add-mask::%s\n' "$token"

send() {
  local payload
  payload=$(jq -cn --arg platform "$1" --arg status "$2" --arg url "${3:-}" \
    '{platform: $platform, status: $status} + (if $url == "" then {} else {url: $url} end)')
  curl --silent --show-error --fail --max-time 15 --retry 1 \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    --data "$payload" "$endpoint" >/dev/null
}

pids=() failed=0
for platform in $(jq -r '.[]' <<< "${WEB_PLATFORMS:-[]}"); do
  case "$platform" in web|api|mcp) ;; *) failed=1; continue ;; esac
  status=building url=
  if [[ "${REPORT_FINISHED:-}" == true ]]; then
    if [[ "${WEB_RESULT:-}" == ok && -n "${WEB_URL:-}" ]]; then
      status=done url="$WEB_URL"
      case "$platform" in api) url="${url%/}/openapi.json" ;; mcp) url="${url%/}/mcp" ;; esac
    else
      status=error
    fi
  fi
  send "$platform" "$status" "$url" &
  pids+=("$!")
done

native_results=${NATIVE_RESULTS:-'{}'}
for platform in $(jq -r '.[]' <<< "${NATIVE_PLATFORMS:-[]}"); do
  case "$platform" in android|ios|macos|linux|windows) ;; *) failed=1; continue ;; esac
  status=building url=
  if [[ "${REPORT_FINISHED:-}" == true ]]; then
    res=$(jq -r --arg p "$platform" '.[$p].result // ""' <<< "$native_results")
    url=$(jq -r --arg p "$platform" '.[$p].url // ""' <<< "$native_results")
    if [[ "$res" == fallback && "${REPORT_SKIP_FALLBACK:-}" == true ]]; then
      continue
    elif [[ "$res" == ok && -n "$url" ]]; then
      status=done
    else
      status=error url=
    fi
  fi
  send "$platform" "$status" "$url" &
  pids+=("$!")
done

for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid" || failed=1; done

if [[ "$failed" == 1 ]]; then
  echo '::warning::One or more platform statuses could not be sent to Disposabl.'
  exit 1
fi
