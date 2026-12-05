#!/usr/bin/env bash
# Build a private guest root for the nested iPhone Duo checkpoint experiment.
set -euo pipefail

root=/opt/disposabl-nested-duo
disk=$root/guest.ext4
disk_gib=${1:-7}
memory_mib=${2:-6144}
[[ "$disk_gib" =~ ^(7|11)$ && "$memory_mib" =~ ^(6144|8192)$ ]]
scratch=$(mktemp -d /var/tmp/disposabl-nested-duo-build.XXXXXX)
guest=$scratch/guest
cleanup() {
  if mountpoint -q "$guest"; then sudo -n umount -R "$guest"; fi
  if ! mountpoint -q "$guest"; then rmdir "$guest" "$scratch"; fi
}
trap cleanup EXIT

test ! -e "$disk"
sudo -n apt-get update -qq
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  debootstrap qemu-system-x86 qemu-utils rsync linux-image-virtual zstd squashfs-tools
sudo -n install -d -o "$(id -u)" -g "$(id -g)" "$root"
printf '%s\n' "$disk_gib" > "$root/disk-gib"
printf '%s\n' "$memory_mib" > "$root/memory-mib"
kernel=$(printf '%s\n' /boot/vmlinuz-*-generic | sort -V | tail -1)
version=${kernel##*/vmlinuz-}
sudo -n install -m 0644 "$kernel" "$root/kernel"
sudo -n install -m 0644 "/boot/initrd.img-$version" "$root/initrd"

mkdir "$guest"
truncate -s "${disk_gib}G" "$disk"
mkfs.ext4 -q -F -L duo-root "$disk"
sudo -n mount -o loop "$disk" "$guest"
sudo -n debootstrap --variant=minbase noble "$guest" https://archive.ubuntu.com/ubuntu/
cat <<'SOURCES' | sudo -n tee "$guest/etc/apt/sources.list" >/dev/null
deb https://archive.ubuntu.com/ubuntu/ noble main universe
deb https://archive.ubuntu.com/ubuntu/ noble-updates main universe
deb https://security.ubuntu.com/ubuntu/ noble-security main universe
SOURCES
printf '#!/bin/sh\nexit 101\n' | sudo -n tee "$guest/usr/sbin/policy-rc.d" >/dev/null
sudo -n chmod 755 "$guest/usr/sbin/policy-rc.d"
sudo -n cp -L /etc/resolv.conf "$guest/etc/resolv.conf"
sudo -n chroot "$guest" /usr/bin/env DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo -n chroot "$guest" /usr/bin/env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  systemd-sysv udev kmod iproute2 dbus-user-session sudo qemu-guest-agent ca-certificates curl python3 python3-pil python3-dnspython \
  openssl jq mesa-vulkan-drivers ffmpeg libpulse0 libnss3 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libasound2t64 libgl1 libegl1 libxkbcommon0 libxcb-cursor0 zstd procps util-linux mount
sudo -n rm -f "$guest/usr/sbin/policy-rc.d"
sudo -n chroot "$guest" useradd --uid 1000 --create-home --shell /bin/bash user
printf 'user ALL=(ALL) NOPASSWD: ALL\n' | sudo -n tee "$guest/etc/sudoers.d/disposabl-user" >/dev/null
sudo -n chmod 440 "$guest/etc/sudoers.d/disposabl-user"
sudo -n install -d "$guest/var/lib/systemd/linger" "$guest/opt/disposabl-devices" "$guest/opt/x86sim"
sudo -n touch "$guest/var/lib/systemd/linger/user"
printf 'disposabl-duo\n' | sudo -n tee "$guest/etc/hostname" >/dev/null
printf '127.0.0.1 localhost\n127.0.1.1 disposabl-duo\n' | sudo -n tee "$guest/etc/hosts" >/dev/null
sudo -n truncate -s 0 "$guest/etc/machine-id"
sudo -n rsync -a "/lib/modules/$version" "$guest/lib/modules/"
printf 'virtio_console\nsquashfs\noverlay\nloop\n' | sudo -n tee "$guest/etc/modules-load.d/disposabl-nested.conf" >/dev/null
if ((disk_gib >= 11)); then
  sudo -n fallocate -l 1G "$guest/var/tmp/duo.swap"
  sudo -n chmod 0600 "$guest/var/tmp/duo.swap"
  sudo -n mkswap "$guest/var/tmp/duo.swap" >/dev/null
  printf '/var/tmp/duo.swap none swap sw,pri=50 0 0\n' | sudo -n tee -a "$guest/etc/fstab" >/dev/null
fi
sudo -n chroot "$guest" apt-get clean
df -h "$guest"
ls -lh "$root/kernel" "$root/initrd"
echo 'Nested Ubuntu guest root prepared'
