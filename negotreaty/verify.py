"""独立复算与核对（不调用 engine 的执行路径）。

两条独立核对路线：
A. 记录流重放：只读取履约记录，按记录中的资金字段重建台账，
   验证每一步无负库存、终态余额与引擎实测一致、资产总量守恒；
B. 规格独立推演：直接从 input_spec 的条款/时间线/库存出发，
   用本模块自己的规则实现推出“应当发生”的结算与交割，再与实测记录比对。
"""

from __future__ import annotations

import json
from pathlib import Path

from .ledger import Ledger
from .model import digest, parse_time
from .persistence import verify_binding


MONETARY_KINDS = {
    "pledge", "withdraw_collateral", "delivery", "reversal",
    "bridge_funding", "bridge_repay",
    "escrow_deposit", "escrow_refund",
}


def fresh_ledger_from_spec(spec: dict) -> Ledger:
    initial = {k: dict(v) for k, v in spec.get("initial_inventory", {}).items()}
    for acct in spec.get("accounts", []):
        initial.setdefault(acct["id"], {})
    return Ledger(initial)


def replay_records(spec: dict, records: list[dict]) -> dict:
    """按记录 seq 顺序重放所有产生资金变动的记录。

    多方同时清算的环交割记录按 ring_run_id 聚成原子批次重放
    （循环流在批次边界做净头寸校验，不要求逐条严格可执行）；
    其余记录（含拆约/回滚/桥接/双人结算）逐条严格重放。
    """
    ledger = fresh_ledger_from_spec(spec)
    errors = []
    applied = 0
    ordered = sorted(records, key=lambda r: r["seq"])
    i = 0
    while i < len(ordered):
        rec = ordered[i]
        kind = rec["kind"]

        if (
            kind == "delivery"
            and rec.get("settlement_mode") == "simultaneous"
            and rec.get("ring_run_id")
        ):
            rid = rec["ring_run_id"]
            group = []
            j = i
            while (
                j < len(ordered)
                and ordered[j]["kind"] == "delivery"
                and ordered[j].get("ring_run_id") == rid
                and ordered[j].get("settlement_mode") == "simultaneous"
            ):
                group.append(ordered[j])
                j += 1
            legs = [
                {"from": r["from_player"], "to": r["to_player"],
                 "asset": r["asset"], "qty": r["qty"]}
                for r in group
            ]
            try:
                ledger.apply_atomic_batch(legs)
                applied += len(group)
            except Exception as exc:
                errors.append({"record_id": group[0]["id"], "kind": "atomic_batch", "error": str(exc)})
            i = j
            continue

        if kind not in MONETARY_KINDS:
            i += 1
            continue
        try:
            if kind == "pledge":
                ledger.transfer(rec["original_owner"], rec["escrow"], rec["asset"], rec["qty"])
            elif kind == "withdraw_collateral":
                ledger.transfer(rec["escrow"], rec["original_owner"], rec["asset"], rec["qty"])
            elif kind in (
                "delivery", "bridge_funding", "bridge_repay",
                "escrow_deposit", "escrow_refund",
            ):
                # 托管缴存：from=缴存方 to=托管账户；托管退回：from=托管账户 to=原主
                ledger.transfer(rec["from_player"], rec["to_player"], rec["asset"], rec["qty"])
            elif kind == "reversal":
                # 冲销记录的 from/to 已是退回方向
                ledger.transfer(rec["from_player"], rec["to_player"], rec["asset"], rec["qty"])
            applied += 1
        except Exception as exc:  # 重放中出现负库存/缺额即核对失败
            errors.append({"record_id": rec["id"], "kind": kind, "error": str(exc)})
        i += 1
    return {
        "ok": not errors,
        "applied_monetary_records": applied,
        "errors": errors,
        "balances": ledger.balances,
        "non_negative": ledger.all_non_negative(),
    }


def audit_records(spec: dict, records: list[dict], reported_balances: dict) -> dict:
    replay = replay_records(spec, records)
    balance_match = replay["balances"] == reported_balances
    conservation = {}
    before = spec.get("initial_inventory", {})
    after = replay["balances"]
    assets = {a for accts in {**before, **after}.values() for a in accts}
    for asset in sorted(assets):
        total_before = sum(accts.get(asset, 0) for accts in before.values())
        total_after = sum(accts.get(asset, 0) for accts in after.values())
        conservation[asset] = {
            "before": total_before, "after": total_after,
            "conserved": total_before == total_after,
        }
    return {
        "replay_ok": replay["ok"],
        "replay_errors": replay["errors"],
        "non_negative": replay["non_negative"],
        "balance_match_measured": balance_match,
        "balance_diff": _balance_diff(replay["balances"], reported_balances),
        "conservation": conservation,
        "all_conserved": all(c["conserved"] for c in conservation.values()),
    }


def _balance_diff(a: dict, b: dict) -> list[dict]:
    diffs = []
    owners = set(a) | set(b)
    for owner in sorted(owners):
        assets = set(a.get(owner, {})) | set(b.get(owner, {}))
        for asset in sorted(assets):
            x = a.get(owner, {}).get(asset, 0)
            y = b.get(owner, {}).get(asset, 0)
            if x != y:
                diffs.append({"owner": owner, "asset": asset, "recomputed": x, "measured": y})
    return diffs


# --------------------------------------------------------------------- #
# 双人相邻期限场景的独立规则推演
# --------------------------------------------------------------------- #

def independent_two_player_expectation(spec: dict) -> dict:
    """不看引擎记录，只按规格推演 two_player 局面的预期结果。"""
    settlements = sorted(spec["settlements"], key=lambda s: parse_time(s["cutoff_time"]))
    treaties = {t["id"]: t for t in spec["treaties"]}

    # 签署状态（从 script 中的 sign 动作独立统计）
    signatures: dict[str, dict[str, str]] = {t: {} for t in treaties}
    notices = []
    for action in spec.get("script", []):
        if action["action"] == "sign":
            signatures[action["treaty"]][action["player"]] = action["time"]
        elif action["action"] == "terminate_notice":
            target = None
            t = parse_time(action["time"])
            for s in settlements:
                if parse_time(s["cutoff_time"]) >= t:
                    target = s["id"]
                    break
            notices.append({"treaty": action["treaty"], "by": action["by"],
                             "time": action["time"], "target": target})

    expected_settlements = []
    terminated_at = None
    expected_ledger = Ledger(spec.get("initial_inventory", {}))
    expected_delivery_lines = []

    for s in settlements:
        sid = s["id"]
        targeting = [n for n in notices if n["target"] == sid]
        entry = {"settlement_id": sid, "status": None, "deliveries": [],
                 "termination_by": None, "note": ""}

        if terminated_at is not None:
            entry["status"] = "skipped_session_terminated"
            entry["note"] = f"会话已在 {terminated_at} 解约关闭"
        elif targeting:
            notice = sorted(targeting, key=lambda n: n["time"])[0]
            terminated_at = sid
            entry["status"] = "termination_settlement"
            entry["termination_by"] = notice["by"]
            entry["note"] = f"解约通知 {notice['time']} 按条款影响 {sid}"
        else:
            entry["status"] = "executed"
            for tid in s["treaty_ids"]:
                treaty = treaties[tid]
                committed = set(signatures.get(tid, {})) == set(treaty["parties"])
                if not committed:
                    entry["status"] = "blocked_not_committed"
                    continue
                for leg in treaty["terms"]:
                    expected_ledger.transfer(leg["from"], leg["to"], leg["asset"], leg["qty"])
                    line = {
                        "settlement_id": sid, "treaty_id": tid, "leg_id": leg.get("id"),
                        "asset": leg["asset"], "qty": int(leg["qty"]),
                        "from_player": leg["from"], "to_player": leg["to"],
                        "owner_player": leg["from"], "public_time": s["settle_time"],
                    }
                    entry["deliveries"].append(line)
                    expected_delivery_lines.append(line)
        expected_settlements.append(entry)

    return {
        "notices": notices,
        "settlements": expected_settlements,
        "delivery_lines": expected_delivery_lines,
        "final_balances": expected_ledger.balances,
        "terminated_at": terminated_at,
    }


def compare_two_player(spec: dict, result: dict) -> dict:
    expected = independent_two_player_expectation(spec)
    records = result["records"]
    mismatches = []
    checks = []

    def check(name: str, ok: bool, detail: str):
        checks.append({"check": name, "pass": bool(ok), "detail": detail})
        if not ok:
            mismatches.append({"check": name, "detail": detail})

    # 1) 每个结算的状态与交割行
    actual_delivery_lines = [
        r for r in records if r["kind"] == "delivery"
        and r.get("settlement_id") in {s["id"] for s in spec["settlements"]}
    ]
    check(
        "delivery_line_count",
        len(actual_delivery_lines) == len(expected["delivery_lines"]),
        f"实测 {len(actual_delivery_lines)} 条，复算 {len(expected['delivery_lines'])} 条",
    )
    exp_keys = sorted(
        f"{l['settlement_id']}|{l['treaty_id']}|{l['leg_id']}|{l['asset']}|{l['qty']}|{l['from_player']}->{l['to_player']}|{l['public_time']}"
        for l in expected["delivery_lines"]
    )
    act_keys = sorted(
        f"{r['settlement_id']}|{r['treaty_id']}|{r.get('leg_id')}|{r['asset']}|{r['qty']}|{r['from_player']}->{r['to_player']}|{r['public_time']}"
        for r in actual_delivery_lines
    )
    check("delivery_lines_match", exp_keys == act_keys,
          f"期望={exp_keys} 实测={act_keys}")

    # 2) 履约记录所属玩家 = 交付责任方，且公开时点 = 结算时点
    owner_bad = [
        r["id"] for r in actual_delivery_lines
        if r["owner_player"] != r["from_player"]
    ]
    check("record_owner_is_deliverer", not owner_bad, f"所属玩家标注错误：{owner_bad or '无'}")
    time_bad = [
        r["id"] for r in actual_delivery_lines
        if r["public_time"] != next(
            (s["settle_time"] for s in spec["settlements"] if s["id"] == r["settlement_id"]),
            None,
        )
    ]
    check("record_public_time_is_settlement_time", not time_bad, f"公开时点错误：{time_bad or '无'}")

    # 3) 解约裁决落在哪次结算
    term_recs = [r for r in records if r["kind"] == "termination"]
    expected_term_sids = [
        e["settlement_id"] for e in expected["settlements"]
        if e["status"] == "termination_settlement"
    ]
    actual_term_sids = sorted({r["affected_settlement"] for r in term_recs})
    check("termination_affected_settlement",
          actual_term_sids == sorted(expected_term_sids),
          f"解约影响结算 实测={actual_term_sids} 复算={sorted(expected_term_sids)}")
    for r in term_recs:
        check(f"termination_zero_transfer:{r['id']}",
              r.get("transferred_qty") == 0,
              f"解约记录 {r['id']} 转移量={r.get('transferred_qty')}")

    # 4) 终态余额：玩家账户必须与独立推演完全一致；运行时托管账户
    #    （如 P2 的 ESCROW_TE2）在退场/退回后必须余额全零。
    player_ids = {p["id"] for p in spec.get("players", [])}
    actual_player_balances = {k: v for k, v in result["balances"].items() if k in player_ids}
    expected_player_balances = {k: v for k, v in expected["final_balances"].items() if k in player_ids}
    check("final_balances_match",
          actual_player_balances == expected_player_balances,
          f"复算玩家终态={expected_player_balances} 实测={actual_player_balances}")
    extra_accounts = {
        k: v for k, v in result["balances"].items() if k not in player_ids
    }
    escrow_zero = all(all(int(q) == 0 for q in acct.values()) for acct in extra_accounts.values())
    check("runtime_escrow_accounts_zero",
          escrow_zero,
          f"运行时非玩家账户终态={json.dumps(extra_accounts, ensure_ascii=False)}")

    # 5) 记录流重放审计
    audit = audit_records(spec, records, result["balances"])
    check("record_replay_no_negative", audit["replay_ok"] and audit["non_negative"],
          f"重放错误={audit['replay_errors']}")
    check("record_replay_balance_match", audit["balance_match_measured"],
          f"差异={audit['balance_diff']}")
    check("asset_conservation", audit["all_conserved"], json.dumps(audit["conservation"], ensure_ascii=False))

    return {
        "ok": not mismatches,
        "mismatches": mismatches,
        "checks": checks,
        "independent_expectation": {
            "terminated_at": expected["terminated_at"],
            "notice_targets": [(n["by"], n["time"], n["target"]) for n in expected["notices"]],
            "settlements": [
                {"id": e["settlement_id"], "status": e["status"],
                 "delivery_count": len(e["deliveries"]),
                 "termination_by": e["termination_by"]}
                for e in expected["settlements"]
            ],
            "final_balances": expected["final_balances"],
        },
        "record_audit": audit,
    }


def verify_envelope(path: str | Path) -> dict:
    """对保存档做完整独立核对（绑定 + 记录重放 + 场景复算）。"""
    from .persistence import load_envelope
    envelope = load_envelope(path)
    binding = verify_binding(envelope)
    spec = envelope["input_spec"]
    state = envelope["state"]
    result_like = {
        "records": state["records"],
        "balances": state["balances"],
        "settlements": list(state.get("settlement_state", {}).values()),
        "reports": list(state.get("reports", {}).values()),
        "reclaims": state.get("reclaims", []),
        "breaches": [r for r in state["records"] if r["kind"] == "breach"],
        "session_terminated_at": state.get("session_terminated_at"),
    }
    report = {
        "save_path": str(path),
        "scenario_key": envelope.get("scenario_key"),
        "binding": binding,
    }
    if spec.get("key", "").startswith("two_player"):
        recompute = compare_two_player(spec, result_like)
        report["independent_recompute"] = recompute
        report["ok"] = binding["ok"] and recompute["ok"]
    else:
        audit = audit_records(spec, state["records"], state["balances"])
        report["record_audit"] = audit
        report["ok"] = (
            binding["ok"]
            and audit["replay_ok"]
            and audit["non_negative"]
            and audit["balance_match_measured"]
            and audit["all_conserved"]
        )
    return report


def verify_result(spec: dict, result: dict) -> dict:
    """对一次内存运行结果做独立核对（demo 中全部场景使用）。"""
    report = {"scenario_key": spec.get("key")}
    if spec.get("key", "").startswith("two_player"):
        report["independent_recompute"] = compare_two_player(spec, result)
        report["ok"] = report["independent_recompute"]["ok"]
    else:
        audit = audit_records(spec, result["records"], result["balances"])
        report["record_audit"] = audit
        ring_checks = []
        for rp in result["reports"]:
            if rp.get("mode") in ("simultaneous", "split_return", "net", "escrow") and "inventory_check" in rp:
                ring_checks.append({
                    "ring_run_id": rp["ring_run_id"],
                    "mode": rp.get("mode"),
                    "status": rp.get("status"),
                    "inventory_passed": rp["inventory_check"]["passed"],
                    "negative_steps": rp["inventory_check"]["negative_steps"],
                })
        report["ring_inventory"] = ring_checks
        report["ok"] = audit["replay_ok"] and audit["balance_match_measured"] and audit["all_conserved"]
    return report
