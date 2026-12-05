"""政策实验室：托管 vs 同时净额交割、P1/P2 解约规程的实测比较。

``build_policy_comparison()`` 是唯一证据合同：Python CLI 写出
``output/policy_comparison.json``，``web/engine.js`` 的
``buildPolicyLab()`` 逐字段镜像同一计算，``tests/policy_lab_parity.cjs``
对两者做深度相等校验。所有数字都来自真实 Session 运行与独立重放，
不使用任何外部数据。
"""

from __future__ import annotations

from collections import Counter
from copy import deepcopy

from .engine import Session
from .policy import (
    DEFAULT_COMPARISON_PROFILE,
    P1_PROFILE,
    P2_PROFILE,
    POLICY_PROFILES,
)
from .scenarios import (
    EXT_RENEDGE_KEY,
    build_extension_renedge_spec,
    build_ring_world_spec,
)
from .verify import audit_records, verify_result

S1_SETTLE_TIME = "2026-12-04T09:40:00+08:00"
S3_SETTLE_TIME = "2026-12-04T14:10:00+08:00"
RENEDGE_TIME = "2026-12-04T13:55:00+08:00"

JUDGMENT_RULES = [
    {
        "id": "classify_procedure_from_party_view",
        "rule": "离席方重开本人交易记录：若可见 escrow_refund 且接收方为本人，"
                "或可见 exit_credential.procedure=staged_escrow_refund，判定为 P2 "
                "阶段托管即时退回；否则若可见 termination.effective_basis="
                "adjacent_settlement_cutoff_rule，判定为 P1 一次确认再结算；否则 unknown。",
        "dual_evidence": "可见凭据文字 + 台账实际退还筹码必须一致，二者冲突时以实际退还为准并标记。",
    },
    {
        "id": "effective_point_acceptance",
        "rule": "同一延长反悔固定局：P1 的 TE2 termination.effective_at 必须等于 S3 结算时点 "
                f"{S3_SETTLE_TIME[11:16]}（顺延相邻期限）；P2 必须等于反悔通知送达时点 "
                f"{RENEDGE_TIME[11:16]}（托管即时退回），相差 75 分钟。",
    },
    {
        "id": "failed_contract_zero_half",
        "rule": "任何失败合同 failed_contracts[].transferred_qty=0 且 transferred_legs=0；"
                "环形缺货用例 RC2（C 布匹需 2 仅有 1）不得有任何半份资源转移；"
                "托管模式已缴存部分必须在释放前全额原路退回。",
    },
    {
        "id": "credential_asymmetric_visibility",
        "rule": "每次退场出具 1 份 public 凭据（visible_to=[A,B]）与 2 份 private 回执"
                "（visible_to 仅本人）；A 的视图含 PRV-A 但 PRV-B 仅以锁定占位出现，反之亦然。",
    },
    {
        "id": "same_input_same_anchor_sequence",
        "rule": "P1/P2 两次运行使用同一份 spec（同一 input_hash），且 REC-0001 至通知前的"
                "记录序列（S1 交割、两次延长同意）完全相同；分叉只发生在 stage_deposit 之后。",
    },
]


def _money_brief(rec: dict) -> dict:
    return {
        "record_id": rec["id"],
        "asset": rec.get("asset"),
        "asset_name": rec.get("asset_name"),
        "qty": int(rec["qty"]),
        "from_player": rec.get("from_player"),
        "to_player": rec.get("to_player"),
        "at": rec["public_time"],
        "reverses_record_id": rec.get("reverses_record_id"),
    }


def _sum_returned(classification: dict) -> dict:
    return classification.get("returned_chips", {})


def _nonzero_balances(balances: dict) -> dict:
    """去掉数量为 0 的资产键（毛腿原子批次会留下 chip:0 这类零值键）。"""
    return {
        owner: {asset: int(qty) for asset, qty in accts.items() if int(qty) != 0}
        for owner, accts in balances.items()
        if any(int(qty) != 0 for qty in accts.values())
    }


def _extension_section(profile_id: str) -> dict:
    spec = build_extension_renedge_spec()
    session = Session(deepcopy(spec), policy=profile_id).run_script()
    result = session.result()
    records = result["records"]

    te2_terms = [r for r in records if r["kind"] == "termination" and r.get("treaty_id") == "TE2"]
    term = te2_terms[-1]
    te2_notices = [
        r for r in records
        if r["kind"] == "termination_notice" and r.get("treaty_id") == "TE2"
    ]
    notice_rec = te2_notices[-1]
    deposits = [_money_brief(r) for r in records if r["kind"] == "escrow_deposit"]
    refunds = [_money_brief(r) for r in records if r["kind"] == "escrow_refund"]
    deferred = [
        {"record_id": r["id"], "at": r["public_time"], "title": r["title"]}
        for r in records if r["kind"] == "stage_deferred"
    ]
    credentials = [
        {
            "record_id": r["id"],
            "credential_id": r.get("credential_id"),
            "visibility": r.get("visibility"),
            "visible_to": list(r.get("visible_to", [])),
            "credential_scope": r.get("credential_scope"),
            "procedure": r.get("procedure"),
            "effective_at": r.get("effective_at"),
            "title": r["title"],
        }
        for r in records if r["kind"] == "exit_credential"
    ]
    counts = dict(sorted(Counter(r["kind"] for r in records).items()))

    audit = audit_records(spec, records, result["balances"])
    recompute = verify_result(spec, result)
    party = {p: session.classify_termination_procedure(p) for p in ("A", "B")}

    return {
        "profile_id": profile_id,
        "profile_label": POLICY_PROFILES[profile_id]["label"],
        "input_hash": result["input_hash"],
        "record_count": len(records),
        "record_kind_counts": counts,
        "notice_record_id": notice_rec["id"],
        "notice_time": notice_rec["public_time"],
        "termination_record_id": term["id"],
        "effective_at": term.get("effective_at"),
        "effective_basis": term.get("effective_basis"),
        "procedure": term.get("procedure"),
        "transferred_qty": term.get("transferred_qty"),
        "stage_deferred": deferred,
        "deposits": deposits,
        "refunds": refunds,
        "credentials": credentials,
        "reclaims": [
            {
                "id": r["id"], "asset": r["asset"], "qty": r["qty"],
                "original_owner": r["original_owner"], "source": r["source"],
                "related_record_id": r.get("related_record_id"),
            }
            for r in result["reclaims"]
        ],
        "player_balances": {p: dict(result["balances"].get(p, {})) for p in ("A", "B")},
        "escrow_balances": {
            k: dict(v) for k, v in result["balances"].items() if k not in ("A", "B")
        },
        "party_classification": party,
        "audit_ok": audit["replay_ok"] and audit["non_negative"]
        and audit["balance_match_measured"] and audit["all_conserved"],
        "audit": {
            "replay_ok": audit["replay_ok"],
            "non_negative": audit["non_negative"],
            "balance_match_measured": audit["balance_match_measured"],
            "all_conserved": audit["all_conserved"],
            "replay_errors": audit["replay_errors"],
            "balance_diff": audit["balance_diff"],
        },
        "independent_recompute_ok": recompute["ok"],
    }


def _anchor_evidence(session: Session) -> list[dict]:
    records = session.records

    def ids(predicate) -> list[str]:
        return [r["id"] for r in records if predicate(r)]

    anchors = [
        {
            "key": "s1_settle",
            "label": "S1 原约结算（两种规程共享的已完成履约）",
            "time": S1_SETTLE_TIME,
            "record_ids": ids(
                lambda r: r["kind"] == "delivery" and r.get("settlement_id") == "S1"
            ),
        },
        {
            "key": "consent_a",
            "label": "甲方 13:40 同意延长 TE2",
            "time": "2026-12-04T13:40:00+08:00",
            "record_ids": ids(
                lambda r: r["kind"] == "extension_consent"
                and r.get("treaty_id") == "TE2" and r.get("consent_player") == "A"
            ),
        },
        {
            "key": "consent_b",
            "label": "乙方 13:45 同意延长 TE2",
            "time": "2026-12-04T13:45:00+08:00",
            "record_ids": ids(
                lambda r: r["kind"] == "extension_consent"
                and r.get("treaty_id") == "TE2" and r.get("consent_player") == "B"
            ),
        },
        {
            "key": "stage_a",
            "label": "甲方 13:50 阶段动作（P1=跳过 / P2=缴存丝绸×1）",
            "time": "2026-12-04T13:50:00+08:00",
            "record_ids": ids(
                lambda r: r["public_time"] == "2026-12-04T13:50:00+08:00"
                and r.get("treaty_id") == "TE2"
                and (r.get("consent_player") == "A" or r.get("owner_player") == "A"
                     or r.get("from_player") == "A")
                and r["kind"] in ("stage_deferred", "escrow_deposit")
            ),
        },
        {
            "key": "stage_b",
            "label": "乙方 13:51 阶段动作（P1=跳过 / P2=缴存筹码×1）",
            "time": "2026-12-04T13:51:00+08:00",
            "record_ids": ids(
                lambda r: r["public_time"] == "2026-12-04T13:51:00+08:00"
                and r.get("treaty_id") == "TE2"
                and (r.get("consent_player") == "B" or r.get("owner_player") == "B"
                     or r.get("from_player") == "B")
                and r["kind"] in ("stage_deferred", "escrow_deposit")
            ),
        },
        {
            "key": "renedge_notice",
            "label": "乙方 13:55 反悔并送达解约通知",
            "time": RENEDGE_TIME,
            "record_ids": ids(
                lambda r: r["kind"] == "termination_notice" and r.get("treaty_id") == "TE2"
            ),
        },
        {
            "key": "effect_point",
            "label": "解约生效点（P1=S3 的 14:10；P2=通知的 13:55）",
            "time": None,
            "record_ids": ids(
                lambda r: r["kind"] == "termination" and r.get("treaty_id") == "TE2"
            ),
            "refund_record_ids": ids(lambda r: r["kind"] == "escrow_refund"),
        },
        {
            "key": "s3_close",
            "label": "S3 14:10 结算栏落点（P1 裁决生效 / P2 跳过关闭）",
            "time": S3_SETTLE_TIME,
            "record_ids": ids(lambda r: r["public_time"] == S3_SETTLE_TIME),
        },
    ]
    return anchors


def _ring_matrix() -> list[dict]:
    rows: list[dict] = []
    for shortage in (False, True):
        world = "ring_partial_default" if shortage else "ring_cyclic_normal"
        for mode in ("simultaneous", "net", "escrow"):
            spec = build_ring_world_spec(shortage)
            session = Session(deepcopy(spec))
            session.pledge_collateral("COL1", "2026-12-04T11:00:00+08:00")
            report = session.run_ring(
                "R1", mode=mode,
                public_time="2026-12-04T11:05:00+08:00", round_no=1,
            )
            audit = audit_records(spec, session.records, session.ledger.balances)
            failed = report.get("failed_contracts", []) or []
            rows.append({
                "world": world,
                "shortage": shortage,
                "mode": mode,
                "status": report.get("status"),
                "delivered_count": len(report.get("delivered", []) or []),
                "deposit_count": len(report.get("deposits", []) or []),
                "refund_count": len(report.get("refunds", []) or []),
                "rollback_count": len(report.get("rollbacks", []) or []),
                "reclaim_count": len(report.get("reclaims", []) or []),
                "failed_contracts": failed,
                "zero_half_ok": (
                    all(f.get("transferred_qty") == 0 and f.get("transferred_legs") == 0
                        for f in failed)
                    if failed else True
                ),
                "failed_contract_ids": [f.get("contract_id") for f in failed],
                "player_balances": {
                    p: dict(session.ledger.balances.get(p, {}))
                    for p in ("A", "B", "C", "D")
                },
                "escrow_account": report.get("escrow_account"),
                "escrow_balance_after": report.get("escrow_balance_after"),
                "inventory_passed": (report.get("inventory_check") or {}).get("passed"),
                "audit_ok": audit["replay_ok"] and audit["non_negative"]
                and audit["balance_match_measured"] and audit["all_conserved"],
            })
    return rows


def _build_checks(ext: dict, ring_rows: list[dict]) -> list[dict]:
    p1 = ext["P1"]
    p2 = ext["P2"]
    checks: list[dict] = []

    def add(name: str, ok: bool, detail: str) -> None:
        checks.append({"check": name, "pass": bool(ok), "detail": detail})

    add("same_input_hash_p1_p2", p1["input_hash"] == p2["input_hash"],
        f"P1={p1['input_hash'][:26]}… P2={p2['input_hash'][:26]}…")
    add("p1_effective_at_s3_1410",
        p1["effective_at"] == S3_SETTLE_TIME
        and p1["effective_basis"] == "adjacent_settlement_cutoff_rule",
        f"effective_at={p1['effective_at']} basis={p1['effective_basis']}")
    add("p2_effective_at_notice_1355",
        p2["effective_at"] == RENEDGE_TIME
        and p2["effective_basis"] == "escrow_refund_immediate",
        f"effective_at={p2['effective_at']} basis={p2['effective_basis']}")
    p2_returned_a = p2["party_classification"]["A"]["returned_chips"]
    p2_returned_b = p2["party_classification"]["B"]["returned_chips"]
    add("p2_actual_refunds_silk1_chip1",
        p2_returned_a.get("silk") == 1 and p2_returned_b.get("chip") == 1
        and len(p2["refunds"]) == 2,
        f"A returned={p2_returned_a}；B returned={p2_returned_b}；refund_records={len(p2['refunds'])}")
    add("p1_no_refund_before_settlement",
        len(p1["refunds"]) == 0 and len(p1["deposits"]) == 0
        and len(p1["stage_deferred"]) == 2,
        f"refunds={len(p1['refunds'])} deposits={len(p1['deposits'])} deferred={len(p1['stage_deferred'])}")
    add("both_profiles_audit_and_recompute",
        p1["audit_ok"] and p2["audit_ok"]
        and p1["independent_recompute_ok"] and p2["independent_recompute_ok"],
        f"P1 audit={p1['audit_ok']} recompute={p1['independent_recompute_ok']}；"
        f"P2 audit={p2['audit_ok']} recompute={p2['independent_recompute_ok']}")
    add("classifier_p1_adjacent_for_both_parties",
        p1["party_classification"]["A"]["procedure"] == P1_PROFILE
        and p1["party_classification"]["B"]["procedure"] == P1_PROFILE,
        f"A={p1['party_classification']['A']['procedure']} "
        f"B={p1['party_classification']['B']['procedure']}")
    add("classifier_p2_escrow_for_both_parties",
        p2["party_classification"]["A"]["procedure"] == P2_PROFILE
        and p2["party_classification"]["B"]["procedure"] == P2_PROFILE,
        f"A={p2['party_classification']['A']['procedure']} "
        f"B={p2['party_classification']['B']['procedure']}")
    for pid in ("A", "B"):
        p1_view = p1["party_classification"][pid]
        p2_view = p2["party_classification"][pid]
        add(f"credential_visibility_{pid}",
            len([c for c in p1["credentials"] if c["visibility"] == "public"]) == 1
            and len([c for c in p1["credentials"]
                     if c["visibility"] == "private" and c["visible_to"] == [pid]]) == 1
            and len(p2_view["locked_credentials"]) == 1
            and len(p1_view["locked_credentials"]) == 1,
            f"{pid} 私有回执可见、对方私有回执被锁定："
            f"P2 locked={[c['credential_id'] for c in p2_view['locked_credentials']]}")

    for row in ring_rows:
        add(f"ring_audit_{row['world']}_{row['mode']}", row["audit_ok"],
            f"status={row['status']} delivered={row['delivered_count']} "
            f"deposits={row['deposit_count']} refunds={row['refund_count']}")
    shortage_rows = [r for r in ring_rows if r["shortage"]]
    add("ring_shortage_all_modes_zero_half",
        all(r["zero_half_ok"] and "RC2" in r["failed_contract_ids"] for r in shortage_rows),
        "; ".join(f"{r['mode']}:{r['status']}:{r['failed_contract_ids']}" for r in shortage_rows))
    normal = [r for r in ring_rows if not r["shortage"]]
    finals = [_nonzero_balances(r["player_balances"]) for r in normal]
    add("ring_normal_three_implementations_same_final_balances",
        finals[0] == finals[1] == finals[2],
        f"sim={finals[0]} net={finals[1]} escrow={finals[2]}（已归一化零值键）")
    esc_normal = next(r for r in normal if r["mode"] == "escrow")
    add("ring_escrow_normal_account_emptied",
        esc_normal["escrow_balance_after"] == {}
        or all(q == 0 for q in (esc_normal["escrow_balance_after"] or {}).values()),
        f"escrow_balance_after={esc_normal['escrow_balance_after']}")
    short_esc = next(r for r in shortage_rows if r["mode"] == "escrow")
    add("ring_shortage_escrow_refunds_collected_deposits",
        short_esc["status"] == "rejected_escrow_refunded"
        and short_esc["refund_count"] >= 1
        and short_esc["zero_half_ok"],
        f"status={short_esc['status']} deposits={short_esc['deposit_count']} "
        f"refunds={short_esc['refund_count']}")
    return checks


def _rule_choice(ring_rows: list[dict], checks: list[dict]) -> dict:
    by = {(r["world"], r["mode"]): r for r in ring_rows}
    n_sim = by[("ring_cyclic_normal", "simultaneous")]
    n_net = by[("ring_cyclic_normal", "net")]
    n_esc = by[("ring_cyclic_normal", "escrow")]
    s_sim = by[("ring_partial_default", "simultaneous")]
    s_net = by[("ring_partial_default", "net")]
    s_esc = by[("ring_partial_default", "escrow")]

    return {
        "executable_switch": {
            "python_api": "Session(spec, policy='confirm_net_adjacent'|'staged_escrow_refund').run_script()",
            "cli": "python3 -m negotreaty scenario two_player_extension_renedge --policy <profile>",
            "http": "GET /api/policy-lab；POST 由 Web 引擎以 policy 参数运行（app.js 政策分段）",
            "web": "虚拟桌面「政策实验室」面板 P1/P2 分段切换；局面操作面板同样按画像执行",
            "profiles": [
                {"id": pid, "label": POLICY_PROFILES[pid]["label"],
                 "termination": POLICY_PROFILES[pid]["termination"],
                 "staging": POLICY_PROFILES[pid]["staging"]}
                for pid in (P1_PROFILE, P2_PROFILE)
            ],
        },
        "ring_cyclic_feasible": {
            "choose": "net",
            "implementation_label": "同时净额交割（net_settlement，3 条净腿）",
            "measured_cost": {
                "simultaneous": {"records_deliveries": n_sim["delivered_count"],
                                  "postings": n_sim["delivered_count"],
                                  "custody_accounts": 0,
                                  "status": n_sim["status"]},
                "net": {"records_deliveries": n_net["delivered_count"],
                        "postings": n_net["delivered_count"],
                        "custody_accounts": 0,
                        "status": n_net["status"]},
                "escrow": {"deposit_postings": n_esc["deposit_count"],
                           "release_postings": n_esc["delivered_count"],
                           "total_postings": n_esc["deposit_count"] + n_esc["delivered_count"],
                           "custody_accounts": [n_esc["escrow_account"]],
                           "status": n_esc["status"]},
            },
            "reason": "环可行且净头寸非负时，净额交割把 6 条毛腿（含筹码 3 环全额抵消）"
                      "压缩为 3 条净腿，与 simultaneous/escrow 终态完全相同；"
                      "net 无托管占用、过账最少，作为循环条约的实测规则选择。",
        },
        "ring_partial_default": {
            "choose": "atomic_reject_or_escrow_refund",
            "implementation_label": "批次前校验原子拒绝（net/simultaneous）；已缴存则托管释放前全额退回（escrow）",
            "measured_cost": {
                "simultaneous": {"status": s_sim["status"], "delivered": s_sim["delivered_count"],
                                 "refunds": s_sim["refund_count"],
                                 "failed_contracts": s_sim["failed_contract_ids"]},
                "net": {"status": s_net["status"], "delivered": s_net["delivered_count"],
                        "refunds": s_net["refund_count"],
                        "failed_contracts": s_net["failed_contract_ids"]},
                "escrow": {"status": s_esc["status"], "deposits_collected": s_esc["deposit_count"],
                           "refunds_returned": s_esc["refund_count"],
                           "failed_contracts": s_esc["failed_contract_ids"]},
            },
            "reason": "C 布匹需 2 仅有 1（RC2）：三种实现都保证 RC2 零转移半份；"
                      "net/simultaneous 在入账前按净头寸判定并原子拒绝、零移动代价最低；"
                      "escrow 先收净缴存，失败时把已收的 RC1 粮食×2 原路退回并登记 RCL，"
                      "适合“先保留可撤销交换”的政策叙事，资源退回与凭据更显式。",
        },
        "two_player_extension_renedge": {
            "choose": DEFAULT_COMPARISON_PROFILE,
            "default_profile": DEFAULT_COMPARISON_PROFILE,
            "p1_effective_at": "2026-12-04T14:10:00+08:00",
            "p2_effective_at": "2026-12-04T13:55:00+08:00",
            "effective_point_delay_minutes": 75,
            "measured_reason": [
                "验收局面中 A 13:40 同意、B 13:45 同意延长，B 13:55 反悔；"
                "P1 受 EC-EXT-02 相邻截止规则约束，生效点推迟到 S3 结算 14:10（延迟 75 分钟），"
                "期间 TE2 交换未交割但也无资源锁定。",
                "P2 在通知送达 13:55 即生效，A 的丝绸×1 与 B 的筹码×1 经 escrow_refund "
                "实际原路退回（RCL-001/RCL-002），并出具公共凭据与 A/B 私有回执；"
                "A、B 离席后各自重开记录，仅凭可见文字与退还筹码即可判定规程。",
                "两套规程最终玩家余额完全相同（A 布0/丝1/粮2，B 粮0/筹1/布2），"
                "差别在生效时点、资源锁定时长与信息公开时点，而非终态分配。",
            ],
            "retained_comparison_basis": {
                "key": "two_player_after",
                "clause": "EC-2P-01",
                "rule": "first_settlement_with_cutoff_at_or_after_notice",
                "basis": "09:35 通知晚于 S1 截止 09:30，按相邻期限影响 S2（10:10）；"
                         "作为 P1 相邻裁决规程的留存对照局与默认桌面入口。",
            },
        },
        "default_profile": DEFAULT_COMPARISON_PROFILE,
        "profile_switch_note": "默认选 P2 用于“延长后一方反悔”的验收决策（即时生效+实际退回+分级凭据）；"
                                "P1 作为合规的一次确认再结算候选保留，legacy 画像保证七个既有局面语义不变。",
        "all_checks_pass": all(c["pass"] for c in checks),
    }


def build_policy_comparison() -> dict:
    ext = {
        "P1": _extension_section(P1_PROFILE),
        "P2": _extension_section(P2_PROFILE),
    }
    # 用两个已运行会话重新取锚点证据（section 内未保留 session）
    p1_spec = build_extension_renedge_spec()
    p1_session = Session(deepcopy(p1_spec), policy=P1_PROFILE).run_script()
    p2_spec = build_extension_renedge_spec()
    p2_session = Session(deepcopy(p2_spec), policy=P2_PROFILE).run_script()
    anchors = [
        {
            "key": a["key"], "label": a["label"], "time": a["time"],
            "P1": {k: v for k, v in a.items() if k in ("record_ids", "refund_record_ids")},
            "P2": {k: v for k, v in b.items() if k in ("record_ids", "refund_record_ids")},
        }
        for a, b in zip(_anchor_evidence(p1_session), _anchor_evidence(p2_session))
    ]
    ring_rows = _ring_matrix()
    checks: list[dict] = []
    checks.extend(_build_checks(ext, ring_rows))
    choice = _rule_choice(ring_rows, checks)
    return {
        "schema": "negotreaty-policy-comparison/v1",
        "fixture_key": EXT_RENEDGE_KEY,
        "fixed_conditions": {
            "players": ["A 甲方·林砚", "B 乙方·周珩"],
            "initial_inventory": {
                "A": {"cloth": 2, "silk": 1},
                "B": {"grain": 2, "chip": 1},
            },
            "timeline": {
                "S1_cutoff": "2026-12-04T09:30:00+08:00",
                "S1_settle": S1_SETTLE_TIME,
                "extension_consent_A": "2026-12-04T13:40:00+08:00",
                "extension_consent_B": "2026-12-04T13:45:00+08:00",
                "stage_deposit_A": "2026-12-04T13:50:00+08:00",
                "stage_deposit_B": "2026-12-04T13:51:00+08:00",
                "renedge_notice_B": RENEDGE_TIME,
                "S3_cutoff": "2026-12-04T14:00:00+08:00",
                "S3_settle": S3_SETTLE_TIME,
            },
            "ring_shortage": {"contract": "RC2", "asset": "cloth", "required": 2, "available": 1},
            "input_provenance": "全部为 negotreaty/scenarios.py 内置固定构造器常量，无外部数据",
        },
        "profiles": [
            {
                "id": pid,
                "label": POLICY_PROFILES[pid]["label"],
                "confirmation": POLICY_PROFILES[pid]["confirmation"],
                "clearing": POLICY_PROFILES[pid]["clearing"],
                "termination": POLICY_PROFILES[pid]["termination"],
                "staging": POLICY_PROFILES[pid]["staging"],
                "credentials": POLICY_PROFILES[pid]["credentials"],
                "disclosure": POLICY_PROFILES[pid]["disclosure"],
                "effective_point_rule": POLICY_PROFILES[pid]["effective_point_rule"],
            }
            for pid in (P1_PROFILE, P2_PROFILE)
        ],
        "extension": {
            "P1": ext["P1"],
            "P2": ext["P2"],
            "anchors": anchors,
        },
        "ring_matrix": ring_rows,
        "judgment_rules": JUDGMENT_RULES,
        "rule_choice": choice,
        "checks": checks,
        "ok": all(c["pass"] for c in checks),
    }
