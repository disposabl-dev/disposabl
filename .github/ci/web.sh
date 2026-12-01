#!/usr/bin/env bash
set -euo pipefail
ci_dir=$(cd "$(dirname "$0")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}
cd "$root"
source "$ci_dir/convex-env.sh"
public_site=$(bun --no-env-file "$ci_dir/app-origin.mjs" "${PR_NUMBER:-}")
claim_preview() {
  [[ -n "${CONVEX_SELF_HOSTED_URL:-}" ]] && return 0
  [[ "${PR_NUMBER:-}" =~ ^[0-9]+$ && "${CONVEX_DEPLOY_KEY:-}" == preview:*:*\|* ]] || { echo 'A numeric PR and preview deploy key are required' >&2; exit 1; }
  # Same claim request as the installed Convex CLI. Never print the response.
  local credentials
  credentials=$(mktemp "${RUNNER_TEMP:-/tmp}/convex-preview.XXXXXXXX")
  chmod 600 "$credentials"
  bun -e '
    const key = process.env.CONVEX_DEPLOY_KEY, [kind, teamSlug, projectSlug] = key.split("|")[0].split(":");
    if (kind !== "preview" || !teamSlug || !projectSlug) throw Error("Invalid preview key");
    const res = await fetch("https://api.convex.dev/api/claim_preview_deployment", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ projectSelection: { kind: "teamAndProjectSlugs", teamSlug, projectSlug }, identifier: `pr-${process.env.PR_NUMBER}`, reuse: true }) });
    if (!res.ok) throw Error(`Preview claim failed: HTTP ${res.status}`);
    const { adminKey, instanceUrl } = await res.json();
    if (typeof adminKey !== "string" || !adminKey.includes("|") || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(instanceUrl)) throw Error("Invalid preview credentials");
    await Bun.write(process.argv[1], JSON.stringify({ adminKey, instanceUrl }));
  ' "$credentials"
  CONVEX_SELF_HOSTED_URL=$(bun -e 'console.log(JSON.parse(await Bun.file(process.argv[1]).text()).instanceUrl)' "$credentials")
  CONVEX_SELF_HOSTED_ADMIN_KEY=$(bun -e 'console.log(JSON.parse(await Bun.file(process.argv[1]).text()).adminKey)' "$credentials")
  rm -f "$credentials"
  export CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY
  [[ -z "${GITHUB_ACTIONS:-}" ]] || printf '::add-mask::%s\n' "$CONVEX_SELF_HOSTED_ADMIN_KEY"
  unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT
}
origins() {
  if [[ -n "${CONVEX_RELAY_CLOUD:-}" ]]; then
    url=$CONVEX_RELAY_CLOUD
    site=$CONVEX_RELAY_SITE
  elif [[ -n "${CONVEX_SELF_HOSTED_URL:-}" && "${CONVEX_SELF_HOSTED_URL}" == https://*.convex.cloud ]]; then
    url=$CONVEX_SELF_HOSTED_URL
    site="${CONVEX_SELF_HOSTED_URL%.cloud}.site"
  elif [[ -n "${CONVEX_DEPLOY_KEY:-}" || -n "${CONVEX_SELF_HOSTED_URL:-}" ]]; then
    url=$(bun run convex env get CONVEX_CLOUD_URL 2>/dev/null || true)
    url=${url:-${CONVEX_SELF_HOSTED_URL:-}}
    site=$(bun run convex env get CONVEX_SITE_URL 2>/dev/null || true)
    [[ -z "$site" && "$url" == *.convex.cloud ]] && site="${url%.cloud}.site"
  else
    local targets
    targets=$(bun --no-env-file "$ci_dir/convex-relay.mjs" origins)
    url=${targets%%$'\n'*}
    site=${targets#*$'\n'}
  fi
  [[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ && "$site" =~ ^https://[a-zA-Z0-9.-]+$ ]]
}
if [[ ${1:-} == origins ]]; then
  cd packages/backend
  [[ "${EXACT_BACKEND_DEPS_READY:-0}" == 1 ]] || bun install --frozen-lockfile --silent
  if [[ -n "${PR_NUMBER:-}" && -n "${CONVEX_DEPLOY_KEY:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then
    claim_preview
    printf 'CONVEX_SELF_HOSTED_URL=%s\nCONVEX_SELF_HOSTED_ADMIN_KEY=%s\n' "$CONVEX_SELF_HOSTED_URL" "$CONVEX_SELF_HOSTED_ADMIN_KEY" >> "$GITHUB_ENV"
  fi
  origins
  printf 'CONVEX_ORIGIN=wss://%s\nCONVEX_SITE_ORIGIN=%s\n' "${url#https://}" "${public_site:-$site}" >> "$GITHUB_ENV"
  exit 0
fi
: "${WEB:?Set WEB to true or false}"
[[ "$WEB" == true || "$WEB" == false ]] || { echo 'Invalid WEB value' >&2; exit 1; }
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true && -z "${CONVEX_DEPLOY_KEY:-}" && -z "${CONVEX_SELF_HOSTED_URL:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then
  exec bun --no-env-file "$ci_dir/convex-relay.mjs" run bash "$ci_dir/web.sh"
fi
if [[ "$WEB" == true ]]; then
  : "${EXACT:?Run setup.sh web first}"
  mkdir -p apps/apps/.exact
  ln -sfn "$EXACT" apps/apps/.exact/checkout
  [[ "${EXACT_APP_DEPS_READY:-0}" == 1 ]] || (cd apps/apps && bun install --frozen-lockfile)
fi
if [[ "${PREVIEW_BUILD_ONLY:-false}" == true ]]; then
  [[ "${PR_NUMBER:-}" =~ ^[0-9]+$ ]] || { echo 'Build-only mode requires a PR' >&2; exit 1; }
  url=https://example.convex.cloud site=https://example.convex.site
else
  cd "$root/packages/backend"
  [[ "${EXACT_BACKEND_DEPS_READY:-0}" == 1 ]] || bun install --frozen-lockfile --silent
  bun run generate:platforms
  upload_mode=--prod
  if [[ -n "${PR_NUMBER:-}" && -z "${CONVEX_RELAY_CLOUD:-}" ]]; then
    claim_preview
    upload_mode=--no-prod
  fi
  [[ -z "${CONVEX_RELAY_CLOUD:-}" ]] || upload_mode=--no-prod
  pid_web_build=""
  pre_origin="${CONVEX_ORIGIN:-}" pre_site="${CONVEX_SITE_ORIGIN:-}"
  if [[ -z "$pre_origin" || -z "$pre_site" ]]; then
    if [[ -n "${CONVEX_RELAY_CLOUD:-}" && -n "${CONVEX_RELAY_SITE:-}" ]]; then
      pre_origin="wss://${CONVEX_RELAY_CLOUD#https://}"
      pre_site="${public_site:-$CONVEX_RELAY_SITE}"
    elif [[ -n "${CONVEX_SELF_HOSTED_URL:-}" && "${CONVEX_SELF_HOSTED_URL}" == https://*.convex.cloud ]]; then
      pre_origin="wss://${CONVEX_SELF_HOSTED_URL#https://}"
      pre_site="${public_site:-${CONVEX_SELF_HOSTED_URL%.cloud}.site}"
    fi
  fi
  if [[ "$WEB" == true && -n "$pre_origin" && -n "$pre_site" ]]; then
    (cd "$root/apps/apps" && rm -rf dist/convex && env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL -u CONVEX_DEPLOYMENT CONVEX_ORIGIN="$pre_origin" CONVEX_SITE_ORIGIN="$pre_site" bun --no-env-file exact.mjs web-build --out dist/convex && rm -f dist/convex/.exact-build.json) &
    pid_web_build=$!
  fi
  if [[ -n "${RUNNER_TEMP:-}" ]] && command -v flock >/dev/null 2>&1; then
    { flock -x 9; bun run convex deploy --yes; } 9>"$RUNNER_TEMP/convex-env-inner.lock"
  else
    bun run convex deploy --yes
  fi
  origins
  if [[ -n "$public_site" && "$public_site" != "$site" ]]; then
    printf '%s' "$public_site" | convex_env set PUBLIC_SITE_URL
  fi
  [[ -z "${PR_NUMBER:-}" || "$url" == "${CONVEX_RELAY_CLOUD:-${CONVEX_SELF_HOSTED_URL:-}}" ]] || { echo 'Preview target mismatch' >&2; exit 1; }
fi
[[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ && "$site" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo 'Invalid Convex origins' >&2; exit 1; }
origin="wss://${url#https://}"
if [[ "$WEB" == true ]]; then
  if [[ -n "${pid_web_build:-}" && "$origin" == "$pre_origin" && "${public_site:-$site}" == "$pre_site" ]]; then
    wait "$pid_web_build"
  else
    [[ -z "${pid_web_build:-}" ]] || wait "$pid_web_build" || true
    (cd "$root/apps/apps" && rm -rf dist/convex && env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL -u CONVEX_DEPLOYMENT CONVEX_ORIGIN="$origin" CONVEX_SITE_ORIGIN="${public_site:-$site}" bun --no-env-file exact.mjs web-build --out dist/convex && rm -f dist/convex/.exact-build.json)
  fi
  if [[ "${PREVIEW_BUILD_ONLY:-false}" != true ]]; then bun run static-hosting upload --dist ../../apps/apps/dist/convex "$upload_mode"; fi
fi
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true ]]; then
  [[ -z "${GITHUB_OUTPUT:-}" ]] || printf 'url=%s\n' "$site" >> "$GITHUB_OUTPUT"
  [[ -z "${GITHUB_STEP_SUMMARY:-}" ]] || printf 'App site: %s\n' "${public_site:-$site}" >> "$GITHUB_STEP_SUMMARY"
  [[ -z "${GITHUB_OUTPUT:-}" ]] || printf 'site=%s\n' "$site" >> "$GITHUB_OUTPUT"
fi
