"""可执行的政策画像：两种解约/清算规程的命名合同。

- ``legacy``：七个既有规范局面的原始语义（签署门控 + 脚本指定清算模式），
  不引入凭据与阶段托管，保证旧产物逐字段不变。
- ``confirm_net_adjacent``（候选 P1）：各方一次确认后再结算；延长条约同样
  先取得双方同意；B 在 13:55 反悔的通知按 EC 裁决规则顺延到相邻的 S3
  （14:10）生效；结算时才出具公开+单方私有解约凭据。
- ``staged_escrow_refund``（候选 P2）：延长交换先按阶段保留为可撤销托管
  缴存；反悔通知送达时点（13:55）即把已缴存资源原路退回、解约即时生效，
  并同步出具分级可见凭据；S3 仅留跳过记录。

画像同时被 Python 权威引擎、``policy_lab`` 证据矩阵与 ``web/engine.js``
移植版使用，字段名即跨语言契约。
"""

from __future__ import annotations

from copy import deepcopy

POLICY_LEGACY = "legacy"
POLICY_CONFIRM_NET = "confirm_net_adjacent"
POLICY_STAGED_ESCROW = "staged_escrow_refund"

POLICY_PROFILES: dict[str, dict] = {
    POLICY_LEGACY: {
        "id": POLICY_LEGACY,
        "label": "旧版流程（既有七局面原始语义）",
        "confirmation": "sign_gate_once",
        "clearing": "scripted",
        "termination": "adjacent_settlement",
        "staging": False,
        "credentials": False,
        "disclosure": "at_settlement",
        "effective_point_rule": "affected_settlement.settle_time",
    },
    POLICY_CONFIRM_NET: {
        "id": POLICY_CONFIRM_NET,
        "label": "P1 一次确认再结算 · 相邻期限裁决",
        "confirmation": "confirm_once_then_settle",
        "clearing": "simultaneous_net",
        "termination": "adjacent_settlement",
        "staging": False,
        "credentials": True,
        "disclosure": "notice_record_then_credentials_at_settlement",
        "effective_point_rule": "affected_settlement.settle_time",
    },
    POLICY_STAGED_ESCROW: {
        "id": POLICY_STAGED_ESCROW,
        "label": "P2 阶段保留可撤销交换 · 托管即时退回",
        "confirmation": "staged_revocable_deposits",
        "clearing": "escrow_release",
        "termination": "escrow_refund_immediate",
        "staging": True,
        "credentials": True,
        "disclosure": "private_receipts_at_exit_then_public_credential",
        "effective_point_rule": "termination_notice.public_time",
    },
}

# 验收局面与证据产物采用的默认选择（由 output/policy_comparison.json 的实测
# 指标支撑；这里只是可执行切换的初始值，UI 与 CLI 均可运行时切换）。
DEFAULT_COMPARISON_PROFILE = POLICY_STAGED_ESCROW
P1_PROFILE = POLICY_CONFIRM_NET
P2_PROFILE = POLICY_STAGED_ESCROW


def resolve_policy(policy: str | dict | None, spec: dict | None = None) -> dict:
    """把构造参数 / spec.default_policy 解析为画像 dict（返回深拷贝）。"""
    if isinstance(policy, dict):
        profile = deepcopy(policy)
        profile.setdefault("id", "custom")
        return profile
    pid = policy or (spec or {}).get("default_policy") or POLICY_LEGACY
    if pid not in POLICY_PROFILES:
        raise ValueError(f"未知政策画像：{pid}（可选：{sorted(POLICY_PROFILES)}）")
    return deepcopy(POLICY_PROFILES[pid])


def profile_ids() -> list[str]:
    return list(POLICY_PROFILES.keys())
