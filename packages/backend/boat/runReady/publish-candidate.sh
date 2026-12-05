#!/usr/bin/env bash
# Publish only to the separately provisioned private device-image R2 bucket.
set -euo pipefail
: "${DEVICE_R2_ACCOUNT_ID:?}" "${DEVICE_R2_BUCKET:?}" "${DEVICE_R2_DOMAIN_READ_TOKEN:?}"
: "${DEVICE_R2_WRITE_ACCESS_KEY_ID:?}" "${DEVICE_R2_WRITE_SECRET_ACCESS_KEY:?}"
dir=${1:?Provide the output directory of build.sh}
version=${2:?Provide an immutable release version}
[[ "$version" =~ ^[0-9a-z][0-9a-z-]{0,79}$ ]]
[[ "$DEVICE_R2_ACCOUNT_ID" =~ ^[a-f0-9]{32}$ ]]
[[ "$DEVICE_R2_BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]]
domains="https://api.cloudflare.com/client/v4/accounts/$DEVICE_R2_ACCOUNT_ID/r2/buckets/$DEVICE_R2_BUCKET/domains"
domain_settings() {
  curl --fail --silent --show-error --max-time 20 --config - "$domains/$1" <<CURL
header = "Authorization: Bearer $DEVICE_R2_DOMAIN_READ_TOKEN"
CURL
}
domain_settings managed | jq -e '.success == true and .result.enabled == false' >/dev/null
domain_settings custom | jq -e '.success == true and (.result.domains | type == "array" and all(.[]; .enabled == false))' >/dev/null
( cd "$dir"; sha256sum --strict -c SHA256SUMS )
digest=$(sha256sum "$dir/devices.sqsh" | cut -d ' ' -f 1)
manifest=$(sha256sum "$dir/ranges.json" | cut -d ' ' -f 1)
key="devices/$version/$digest"
r2() {
  RCLONE_CONFIG_DEVICE_TYPE=s3 \
  RCLONE_CONFIG_DEVICE_PROVIDER=Cloudflare \
  RCLONE_CONFIG_DEVICE_ENDPOINT="https://$DEVICE_R2_ACCOUNT_ID.r2.cloudflarestorage.com" \
  RCLONE_CONFIG_DEVICE_ACCESS_KEY_ID="$DEVICE_R2_WRITE_ACCESS_KEY_ID" \
  RCLONE_CONFIG_DEVICE_SECRET_ACCESS_KEY="$DEVICE_R2_WRITE_SECRET_ACCESS_KEY" \
  RCLONE_CONFIG_DEVICE_NO_CHECK_BUCKET=true \
  rclone "$@"
}
r2 copyto --immutable --s3-upload-concurrency 8 --s3-chunk-size 64M \
  "$dir/devices.sqsh" "device:$DEVICE_R2_BUCKET/$key/devices.sqsh"
r2 copyto --immutable "$dir/ranges.json" "device:$DEVICE_R2_BUCKET/$key/ranges.json"
test "$(r2 cat "device:$DEVICE_R2_BUCKET/$key/ranges.json" | sha256sum | cut -d ' ' -f 1)" = "$manifest"
printf 'Candidate %s\nImage SHA-256 %s\nRange manifest SHA-256 %s\n' "$version" "$digest" "$manifest"
