"""基础类型、规范化序列化与输入绑定摘要。

整个项目的状态都使用 JSON 可序列化的 dict 表达，便于保存/恢复，
也便于 Python 权威引擎与 web/engine.js 移植版逐字段对照。
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import Any


class TreatyError(Exception):
    """条约流程的可预期错误（未共同承诺、状态非法等）。"""


class InsufficientStock(TreatyError):
    """台账余额不足以完成一笔交割。"""

    def __init__(self, owner: str, asset: str, need: int, have: int):
        self.owner = owner
        self.asset = asset
        self.need = need
        self.have = have
        self.missing = need - have
        super().__init__(
            f"库存不足：{owner} 的 {asset} 需要 {need}，仅有 {have}，缺 {self.missing}"
        )


def canonical_json(obj: Any) -> str:
    """确定性 JSON 文本：键排序、无多余空白、中文不转义。"""
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(obj: Any) -> str:
    return "sha256:" + hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def parse_time(value: str) -> datetime:
    """解析规格中的公开时点（固定 +08:00 的 ISO 字符串）。"""
    return datetime.fromisoformat(value)


def time_key(value: str) -> str:
    """把时点归一化为可比较的 ISO 字符串（供 JS/Python 对照）。"""
    return parse_time(value).isoformat()


def deep_copy(obj: Any) -> Any:
    return json.loads(json.dumps(obj, ensure_ascii=False))


def index_by_id(items: list[dict], key: str = "id") -> dict[str, dict]:
    return {item[key]: item for item in items}


RECORD_KINDS = {
    "sign",              # 某一方签署
    "commit",            # 双方共同承诺成立
    "settlement",        # 结算批次开始/汇总
    "delivery",          # 一笔实际交割
    "reversal",          # 拆约返还：冲销一笔已执行交割
    "bridge_funding",    # 抵押/托管筹码桥接出资
    "bridge_repay",      # 桥接筹码偿还
    "pledge",            # 第三方抵押物入环
    "withdraw_collateral",  # 第三方撤回抵押物
    "termination_notice",   # 提前解约通知送达
    "termination",       # 解约在某次结算生效
    "session_closed",    # 会话已因解约关闭，后续结算跳过
    "breach",            # 违约记录（归入当轮）
    "ring_detected",     # 识别出最小交易环
    "ring_failed",       # 环清算失败
    "deadlock",          # 拆约顺序无法启动环
    "reclaim",           # 必须原主收回的资产
    "extension_consent",  # 一方同意延长条约（延长确认）
    "stage_deferred",    # 一次确认模式下跳过阶段托管
    "escrow_deposit",    # 阶段托管缴存（可撤销交换入托管账户）
    "escrow_refund",     # 托管解约/失败后原路退回
    "exit_credential",   # 分级可见的解约凭据（公开/单方私有）
}
