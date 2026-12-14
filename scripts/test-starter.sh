#!/usr/bin/env bash
# Exercise the committed CLI without changing either checkout or using a hosted remote.
set -euo pipefail
root=$PWD
starter=$(cd "${1:-../create-disposabl-app}" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export CI=1 TURBO_TELEMETRY_DISABLED=1 npm_config_offline=true

git clone --quiet --local --single-branch --no-tags "$starter" "$tmp/source"
cd "$tmp/source/packages/create-disposabl-app"
echo "Packing starter $(git rev-parse --short HEAD)"
npm pack --offline --silent --pack-destination "$tmp"
cd "$tmp"
npm exec --yes --offline -- ./create-disposabl-app-*.tgz app --platforms android --features none
cd app
cmp .github/scripts/upload-native.mjs "$root/.github/scripts/upload-native.mjs"
cmp packages/disposabl-kit/scripts/publish-ota.ts "$root/packages/disposabl-kit/scripts/publish-ota.ts"

git init -q --bare -b main "$tmp/remote.git"
git init -q -b main
git config user.name "Offline QA"
git config user.email "qa@example.invalid"
git remote add origin "$tmp/remote.git"
git add .
git commit -qm 'Generate Android starter'
git push -qu origin main
git switch -qc feature/android
for name in 'Android preview' 'Android follow-up'; do
  bun -e 'import app from "./disposabl.json"; app.name = process.argv[1]; await Bun.write("disposabl.json", JSON.stringify(app, null, 2) + "\n")' "$name"
  git commit -qam "$name"
  git push -qu origin feature/android
done
git switch -q main
git merge -q --no-ff feature/android -m 'Merge Android preview'
git push -q origin main
test "$(git --git-dir="$tmp/remote.git" rev-parse main)" = "$(git rev-parse HEAD)"

bun install --offline --frozen-lockfile
bun "$tmp/source/packages/create-disposabl-app/test-uploads.mjs"
bun run check
bun run lint
bun run build
test -s apps/app/dist/static/index.html
(cd apps/app && one check --target android)

cd "$root"
DISPOSABL_TEST_STARTER="$tmp/app" bun test packages/backend/tests/{pipeline,ota}.test.js
