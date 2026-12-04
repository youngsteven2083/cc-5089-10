"""规范场景构造器。

覆盖任务要求的全部局面：
1. two_player_after / two_player_before：有提前解约条款的双人局，
   两条生效期限相邻的条约 + 解约送达时点裁决（截止前/截止后）；
2. ring_simultaneous：最小三环多方同时清算，核对无负库存；
3. ring_split_collateral：拆约返还 + 第三方撤回抵押物，结算栏区分
   实际交割资产与必须原主收回的筹码；
4. ring_split_deadlock：同一最小环在无桥接的拆约顺序下循环死锁；
5. ring_shortage_sim / ring_shortage_split：环形交易一方缺货，
   验证“失败合同不转移半份资源”及拆约回滚返还。
"""

from __future__ import annotations

from copy import deepcopy

T0 = "2026-12-04T09:00:00+08:00"


def _players_2p():
    return [
        {"id": "A", "name": "甲方·林砚"},
        {"id": "B", "name": "乙方·周珩"},
    ]


def _assets_2p():
    return [
        {"id": "cloth", "name": "布匹", "unit": "匹"},
        {"id": "grain", "name": "粮食", "unit": "袋"},
        {"id": "silk", "name": "丝绸", "unit": "匹"},
        {"id": "chip", "name": "筹码", "unit": "枚"},
    ]


EC_CLAUSE = {
    "clause_id": "EC-2P-01",
    "title": "双人局提前解约条款",
    "text": (
        "任一方可在本双人局中送达提前解约通知。通知影响第一个截止时间不早于送达时间的"
        "结算：在某轮结算截止前送达的，于该次结算按解约处理；错过截止的，效力顺延至"
        "下一条相邻生效期限的结算。已完成的结算交割不溯及、不回滚。"
    ),
    "rule": "first_settlement_with_cutoff_at_or_after_notice",
}


def build_two_player_spec(timing: str = "after") -> dict:
    """timing='after'：截止后送达（影响相邻的 S2，头条保存局面）；
    timing='before'：截止前送达（影响本次 S1）。"""
    assert timing in ("after", "before")
    notice_time = "2026-12-04T09:35:00+08:00" if timing == "after" else "2026-12-04T09:20:00+08:00"
    return {
        "spec_version": "1.0",
        "key": f"two_player_{timing}",
        "title": "双人局·相邻期限条约与提前解约（" + ("截止后送达" if timing == "after" else "截止前送达") + "）",
        "description": (
            "甲方乙方在虚拟桌面分别签署晨约 T1（期限 P1，结算 S1 截止 09:30）"
            "与相邻的午约 T2（期限 P2，结算 S2 截止 10:00）。"
            f"甲方于 {notice_time[11:16]} 送达提前解约通知，引擎按条款裁决受影响的结算。"
        ),
        "players": _players_2p(),
        "assets": _assets_2p(),
        "initial_inventory": {
            "A": {"cloth": 2, "silk": 1},
            "B": {"grain": 2, "chip": 1},
        },
        "accounts": [],
        "treaties": [
            {
                "id": "T1",
                "title": "晨约·布匹换粮食（生效期限 P1）",
                "parties": ["A", "B"],
                "period": "P1",
                "terms": [
                    {"id": "T1-L1", "from": "A", "to": "B", "asset": "cloth", "qty": 2},
                    {"id": "T1-L2", "from": "B", "to": "A", "asset": "grain", "qty": 2},
                ],
                "early_termination": deepcopy(EC_CLAUSE),
            },
            {
                "id": "T2",
                "title": "午约·丝绸换筹码（相邻生效期限 P2）",
                "parties": ["A", "B"],
                "period": "P2",
                "terms": [
                    {"id": "T2-L1", "from": "A", "to": "B", "asset": "silk", "qty": 1},
                    {"id": "T2-L2", "from": "B", "to": "A", "asset": "chip", "qty": 1},
                ],
                "early_termination": None,
            },
        ],
        "settlements": [
            {
                "id": "S1", "period": "P1", "round": 1,
                "cutoff_time": "2026-12-04T09:30:00+08:00",
                "settle_time": "2026-12-04T09:40:00+08:00",
                "treaty_ids": ["T1"],
            },
            {
                "id": "S2", "period": "P2", "round": 2,
                "cutoff_time": "2026-12-04T10:00:00+08:00",
                "settle_time": "2026-12-04T10:10:00+08:00",
                "treaty_ids": ["T2"],
            },
        ],
        "script": [
            {"action": "sign", "treaty": "T1", "player": "A", "time": "2026-12-04T09:05:00+08:00"},
            {"action": "sign", "treaty": "T1", "player": "B", "time": "2026-12-04T09:06:00+08:00"},
            {"action": "sign", "treaty": "T2", "player": "A", "time": "2026-12-04T09:07:00+08:00"},
            {"action": "sign", "treaty": "T2", "player": "B", "time": "2026-12-04T09:08:00+08:00"},
            {"action": "terminate_notice", "treaty": "T1", "by": "A", "time": notice_time},
            {"action": "settle", "settlement": "S1", "time": "2026-12-04T09:40:00+08:00"},
            {"action": "settle", "settlement": "S2", "time": "2026-12-04T10:10:00+08:00"},
        ],
    }


def _ring_players_assets():
    players = [
        {"id": "A", "name": "甲方·林砚"},
        {"id": "B", "name": "乙方·周珩"},
        {"id": "C", "name": "丙方·陈渡"},
        {"id": "D", "name": "丁方·苏离（第三方）"},
    ]
    assets = [
        {"id": "silk", "name": "丝绸", "unit": "匹"},
        {"id": "grain", "name": "粮食", "unit": "袋"},
        {"id": "cloth", "name": "布匹", "unit": "匹"},
        {"id": "chip", "name": "筹码", "unit": "枚"},
    ]
    return players, assets


def _ring_def():
    return {
        "id": "R1",
        "name": "最小三环（资源依赖环）",
        "split_order": ["RC1", "RC2", "RC3"],
        "bridge_collateral": "COL1",
        "contracts": [
            {
                "id": "RC1",
                "title": "环约一·甲↔乙（筹码/粮食）",
                "parties": ["A", "B"],
                "depends_on": ["RC3"],
                "legs": [
                    {"id": "RC1-L1", "from": "A", "to": "B", "asset": "chip", "qty": 2},
                    {"id": "RC1-L2", "from": "B", "to": "A", "asset": "grain", "qty": 2},
                ],
            },
            {
                "id": "RC2",
                "title": "环约二·乙↔丙（筹码/布匹）",
                "parties": ["B", "C"],
                "depends_on": ["RC1"],
                "legs": [
                    {"id": "RC2-L1", "from": "B", "to": "C", "asset": "chip", "qty": 2},
                    {"id": "RC2-L2", "from": "C", "to": "B", "asset": "cloth", "qty": 2},
                ],
            },
            {
                "id": "RC3",
                "title": "环约三·丙↔甲（筹码/丝绸）",
                "parties": ["C", "A"],
                "depends_on": ["RC2"],
                "legs": [
                    {"id": "RC3-L1", "from": "C", "to": "A", "asset": "chip", "qty": 2},
                    {"id": "RC3-L2", "from": "A", "to": "C", "asset": "silk", "qty": 2},
                ],
            },
        ],
    }


def _collateral_def():
    return [
        {
            "id": "COL1",
            "name": "丁方质押筹码（交易环抵押物）",
            "asset": "chip",
            "qty": 2,
            "owner": "D",
            "account": "ESCROW_D",
            "ring_id": "R1",
        }
    ]


def build_ring_spec(mode_scenario: str) -> dict:
    """mode_scenario:
    - ring_simultaneous: 正常最小环 + 同时清算
    - ring_split_collateral: 正常环 + 拆约返还（桥接）+ 第三方撤回抵押物
    - ring_split_deadlock: 正常环 + 拆约顺序无桥接 -> 循环死锁
    - ring_shortage_sim: 丙方布匹仅 1（需 2，缺半）+ 同时清算 -> 整环拒绝
    - ring_shortage_split: 缺货环 + 拆约返还 -> 部分执行后回滚
    """
    players, assets = _ring_players_assets()
    shortage = mode_scenario.startswith("ring_shortage")
    initial = {
        "A": {"silk": 2},
        "B": {"grain": 2},
        "C": {"cloth": 1 if shortage else 2},
        "D": {"chip": 2},
    }
    spec = {
        "spec_version": "1.0",
        "key": mode_scenario,
        "title": {
            "ring_simultaneous": "最小三环·多方同时清算（无负库存核对）",
            "ring_split_collateral": "最小三环·拆约返还与第三方抵押物撤回",
            "ring_split_deadlock": "最小三环·拆约顺序循环死锁对照",
            "ring_shortage_sim": "环形交易一方缺货·同时清算原子失败",
            "ring_shortage_split": "环形交易一方缺货·拆约返还与全额回滚",
        }[mode_scenario],
        "description": "依赖链 RC1←RC3←RC2←RC1 构成最小三环；筹码流本身也是 3 环。",
        "players": players,
        "assets": assets,
        "initial_inventory": initial,
        "accounts": [{"id": "ESCROW_D", "name": "丁方抵押托管账户"}],
        "treaties": [],
        "settlements": [],
        "rings": [_ring_def()],
        "collateral": _collateral_def(),
        "script": [
            {"action": "pledge_collateral", "collateral": "COL1", "time": "2026-12-04T11:00:00+08:00"},
        ],
    }
    if mode_scenario == "ring_simultaneous":
        spec["script"].append(
            {"action": "run_ring", "ring": "R1", "mode": "simultaneous",
             "time": "2026-12-04T11:05:00+08:00", "round": 1}
        )
    elif mode_scenario == "ring_split_collateral":
        spec["script"].append(
            {"action": "run_ring", "ring": "R1", "mode": "split_return", "bridge": True,
             "time": "2026-12-04T11:05:00+08:00", "round": 1}
        )
        spec["script"].append(
            {"action": "withdraw_collateral", "collateral": "COL1",
             "time": "2026-12-04T11:10:00+08:00"}
        )
    elif mode_scenario == "ring_split_deadlock":
        spec["script"].append(
            {"action": "run_ring", "ring": "R1", "mode": "split_return", "bridge": False,
             "time": "2026-12-04T11:05:00+08:00", "round": 1}
        )
    elif mode_scenario == "ring_shortage_sim":
        spec["script"].append(
            {"action": "run_ring", "ring": "R1", "mode": "simultaneous",
             "time": "2026-12-04T11:05:00+08:00", "round": 1}
        )
    elif mode_scenario == "ring_shortage_split":
        spec["script"].append(
            {"action": "run_ring", "ring": "R1", "mode": "split_return", "bridge": True,
             "time": "2026-12-04T11:05:00+08:00", "round": 1}
        )
    else:
        raise ValueError(f"未知环场景：{mode_scenario}")
    return spec


def build_canonical_specs() -> dict[str, dict]:
    """全部规范局面（键即场景 key）。"""
    specs = {
        "two_player_after": build_two_player_spec("after"),
        "two_player_before": build_two_player_spec("before"),
        "ring_simultaneous": build_ring_spec("ring_simultaneous"),
        "ring_split_collateral": build_ring_spec("ring_split_collateral"),
        "ring_split_deadlock": build_ring_spec("ring_split_deadlock"),
        "ring_shortage_sim": build_ring_spec("ring_shortage_sim"),
        "ring_shortage_split": build_ring_spec("ring_shortage_split"),
    }
    return specs


def summarize_result(result: dict) -> dict:
    """跨实现比对用的规范化投影（Python 与 JS 测试使用同一形状）。"""
    return {
        "key": result["key"],
        "input_hash": result["input_hash"],
        "balances": result["balances"],
        "records": [
            {
                "id": r["id"],
                "seq": r["seq"],
                "kind": r["kind"],
                "round": r["round"],
                "owner_player": r["owner_player"],
                "public_time": r["public_time"],
                "treaty_id": r.get("treaty_id"),
                "settlement_id": r.get("settlement_id"),
                "ring_run_id": r.get("ring_run_id"),
                "contract_id": r.get("contract_id"),
                "status": r.get("status"),
                "asset": r.get("asset"),
                "qty": r.get("qty"),
                "from_player": r.get("from_player"),
                "to_player": r.get("to_player"),
                "resolved_settlement": r.get("resolved_settlement"),
                "affected_settlement": r.get("affected_settlement"),
                "failed_contract_transferred": r.get("failed_contract_transferred"),
                "reverses_record_id": r.get("reverses_record_id"),
            }
            for r in result["records"]
        ],
        "settlements": [
            {"id": s["id"], "status": s["status"], "settle_time": s["settle_time"]}
            for s in result["settlements"]
        ],
        "reports": [
            {
                "ring_run_id": rp.get("ring_run_id"),
                "settlement_id": rp.get("settlement_id"),
                "mode": rp.get("mode"),
                "status": rp.get("status"),
                "cycle": rp.get("cycle"),
                "order": rp.get("order"),
                "delivered_count": len(rp.get("delivered", [])),
                "delivered_keys": [
                    f"{d.get('contract_id') or d.get('treaty_id')}:{d['asset']}x{d['qty']}:{d['from_player']}->{d['to_player']}"
                    for d in rp.get("delivered", [])
                ],
                "reclaim_ids": list(rp.get("reclaims", [])),
                "rollback_count": len(rp.get("rollbacks", [])),
                "failed_contracts": rp.get("failed_contracts", []),
                "inventory_passed": (rp.get("inventory_check") or {}).get("passed"),
            }
            for rp in result["reports"]
        ],
        "reclaims": [
            {
                "id": r["id"], "asset": r["asset"], "qty": r["qty"],
                "original_owner": r["original_owner"],
                "current_holder": r["current_holder"],
                "source": r["source"],
            }
            for r in result["reclaims"]
        ],
        "breach_count": len(result["breaches"]),
        "breach_owners": [b["owner_player"] for b in result["breaches"]],
        "session_terminated_at": result["session_terminated_at"],
    }
