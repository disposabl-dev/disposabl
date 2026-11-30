# Read or write a deployment environment value. Values for set arrive on stdin.
convex_env() (
  run_env() {
    if [[ -n "${CONVEX_DEPLOY_KEY:-}" ]]; then
      cd "${GITHUB_WORKSPACE:?}/packages/backend" && bun run --silent convex env "$@"
    else
      bun --no-env-file "$(dirname "${BASH_SOURCE[0]}")/convex-relay.mjs" env "$@"
    fi
  }
  if [[ "${1:-}" == set && -n "${RUNNER_TEMP:-}" ]] && command -v flock >/dev/null 2>&1; then
    {
      flock -x 9
      run_env "$@"
    } 9>"$RUNNER_TEMP/convex-env-inner.lock"
  else
    run_env "$@"
  fi
)
