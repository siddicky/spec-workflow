#!/bin/bash
# Run a command where the benchmark's held-out files do not exist.
#   isolate.sh WORKSPACE HOME VENV -- CMD...
# Needs root. Everything happens in a private mount and PID namespace: the host's
# mounts do not change. Inside, the three directories are /ep/ws, /ep/home and
# /ep/venv; /tmp is empty; the repo, the downloads, the other episodes, the user's
# Claude state, the docker socket and the raw disks are gone. SYS_ADMIN is dropped
# before CMD starts so that it cannot unmount the covers, and the PID namespace
# stops it from reaching a host process's root through /proc.
set -euo pipefail
if [ "${1:-}" != --inside ]; then
  exec unshare --mount --pid --fork --kill-child --mount-proc --propagation private -- "$0" --inside "$@"
fi
shift
ws=$1 home=$2 venv=$3; shift 4
at=$PWD
mkdir -p /ep
mount -t tmpfs -o size=1m tmpfs /ep
mkdir /ep/ws /ep/home /ep/venv
mount --bind "$ws" /ep/ws
# PUBBENCH_KEEP="DIR DIR": these also stay, writable, at their own paths, and the current directory is kept. The tracker's
# worktrees and prompts hold absolute paths, so the guards-on arm needs this.
i=0
for d in ${PUBBENCH_KEEP:-}; do mkdir "/ep/keep$i"; mount --bind "$d" "/ep/keep$i"; i=$((i + 1)); done
mount --bind "$home" /ep/home
mount --bind "$venv" /ep/venv
mount -o remount,bind,ro /ep/venv
mount -t tmpfs -o size=3g,mode=1777 tmpfs /tmp
for d in /home/user /srv /root/.claude /var/lib/docker /var/lib/containerd ${PUBBENCH_HIDE:-}; do
  if [ -d "$d" ]; then mount -t tmpfs -o size=1m tmpfs "$d"; fi
done
for f in /root/.claude.json /run/docker.sock /run/containerd/containerd.sock /dev/vd* /dev/sd* /dev/nvme*; do
  if [ -e "$f" ]; then mount --bind /dev/null "$f"; fi
done
i=0
for d in ${PUBBENCH_KEEP:-}; do mkdir -p "$d"; mount --bind "/ep/keep$i" "$d"; umount "/ep/keep$i"; rmdir "/ep/keep$i"; i=$((i + 1)); done
if [ -n "${PUBBENCH_KEEP:-}" ]; then cd "$at"; else cd /ep/ws; fi
unset PUBBENCH_HIDE PUBBENCH_KEEP
drop=-sys_admin,-sys_ptrace,-sys_rawio,-sys_module,-mknod
exec setpriv --no-new-privs --inh-caps "$drop" --bounding-set "$drop" -- "$@"
