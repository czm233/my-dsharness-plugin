#!/usr/bin/env bash
# 给 dsh-doyourweb 重新打「停止必达」超时补丁。
# 插件升级 / pnpm 重装会把 lib/host.js 还原成上游版本，升级后跑一次即可。
# 用法：bash scripts/apply-doyourweb-stop-timeout.sh [包目录]
set -euo pipefail

PKG="${1:-$HOME/.dsh/profiles/desktop/node_modules/dsh-doyourweb}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PATCH="$ROOT/patches/doyourweb-0.2.9-stop-timeout.patch"

[ -f "$PKG/lib/host.js" ] || { echo "找不到 $PKG/lib/host.js"; exit 1; }
if grep -q "boundedWait(" "$PKG/lib/host.js"; then
  echo "已经是打过补丁的版本，跳过。"
  exit 0
fi

mkdir -p "$HOME/.dsh/backups"
cp "$PKG/lib/host.js" "$HOME/.dsh/backups/doyourweb-host.js.bak-$(date +%Y%m%d-%H%M%S)-pre-patch"
patch -p1 -d "$PKG" < "$PATCH"
echo "已打补丁：$PKG/lib/host.js（重启 DSH 后生效）"
