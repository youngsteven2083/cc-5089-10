#!/usr/bin/env bash
# 协商条约项目 · 一键全链路回归
# 顺序：Python 单元测试 → Python 权威 demo（产出 output/ 与 parity 基准）
#       → JS/Python 跨实现 parity → 浏览器 DOM 冒烟（app.js 渲染与交互）
set -euo pipefail

cd "$(dirname "$0")"
ROOT="$(pwd)"

echo "======================================================================"
echo " 协商条约 · 全链路验证  ($ROOT)"
echo "======================================================================"

echo ""
echo "[1/4] Python 单元测试（tests/test_engine.py，15 项）"
python3 -m unittest discover -s tests -t .

echo ""
echo "[2/4] Python 权威引擎 demo：7 场景 + 独立复算 + 保存/恢复绑定"
python3 -m negotreaty demo

echo ""
echo "[3/4] JS 移植 vs Python 产物深比较（node tests/js_parity.cjs）"
node tests/js_parity.cjs

echo ""
echo "[4/4] 图形前端 DOM 冒烟（node tests/web_dom_smoke.cjs）"
node tests/web_dom_smoke.cjs

echo ""
echo "======================================================================"
echo " 全部验证通过。图形入口两种打开方式："
echo "   1) 直接双击/浏览器打开： $ROOT/web/index.html （本地 JS 引擎，无需服务）"
echo "   2) 启动带 Python 权威 API 的虚拟桌面： ./gui.sh"
echo "      或： python3 -m negotreaty gui   （默认 http://127.0.0.1:8765）"
echo " 证据产物： $ROOT/output/checklist.json （15 条需求核对）"
echo "======================================================================"
