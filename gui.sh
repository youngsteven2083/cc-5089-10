#!/usr/bin/env bash
# 启动协商条约虚拟桌面（托管 web/ 并提供 /api/scenario/<key> 权威对照）
set -euo pipefail
cd "$(dirname "$0")"
exec python3 -m negotreaty gui
