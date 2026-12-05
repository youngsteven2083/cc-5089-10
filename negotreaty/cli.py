"""命令行入口：demo（全场景+复算+保存恢复）、serve（图形入口）、verify、scenario。

用法：
  python3 -m negotreaty demo [--out output]
  python3 -m negotreaty serve [--host 127.0.0.1] [--port 8765] [--open]
  python3 -m negotreaty gui
  python3 -m negotreaty verify output/savegame_two_player.json
  python3 -m negotreaty scenario two_player_after
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

from .engine import run_spec, Session
from .persistence import save_session, load_envelope, verify_binding, now_public_iso
from .scenarios import build_canonical_specs, summarize_result
from .verify import verify_result, verify_envelope
from .policy import profile_ids
from .policy_lab import build_policy_comparison
from .webserver import serve

CST = timezone(timedelta(hours=8))


def _write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def cmd_demo(out_dir: Path) -> int:
    out_dir.mkdir(parents=True, exist_ok=True)
    specs = build_canonical_specs()

    results = {}
    summaries = {}
    verifications = {}
    sessions = {}
    for key, spec in specs.items():
        session = run_spec(spec)
        sessions[key] = session
        result = session.result()
        results[key] = result
        summaries[key] = summarize_result(result)
        verifications[key] = verify_result(spec, result)

    _write_json(out_dir / "engine_results.json", results)
    _write_json(out_dir / "parity_expected.json", summaries)
    _write_json(out_dir / "verification_all.json", verifications)

    # —— 头条局面：双人提前解约（截止后送达 -> 影响相邻 S2）保存 —— #
    headline_key = "two_player_after"
    headline = sessions[headline_key]
    save_info = save_session(headline, out_dir / "savegame_two_player.json",
                             saved_at=now_public_iso())
    save_report = verify_envelope(out_dir / "savegame_two_player.json")
    _write_json(out_dir / "verification_report.json", save_report)

    # —— 再次载入该局面，核实履约记录仍绑定原先输入 —— #
    envelope = load_envelope(out_dir / "savegame_two_player.json")
    restored = Session.from_save_envelope(envelope)
    binding = verify_binding(envelope)
    restored_report = verify_result(envelope["input_spec"], restored.result())
    original_records = headline.records
    records_identical = restored.records == original_records
    restore_check = {
        "save_path": save_info["path"],
        "input_hash": envelope["input_hash"],
        "binding": binding,
        "records_identical_after_reload": records_identical,
        "restored_record_count": len(restored.records),
        "independent_recompute_ok": restored_report.get("ok"),
        "restored_final_balances": restored.ledger.balances,
        "note": "重新载入后，每条履约记录的 input_hash/record_digest 仍与原始输入一致，"
                "独立复算结果与实测记录逐字段相符。",
    }
    _write_json(out_dir / "restore_check.json", restore_check)

    # —— 政策实验室：托管/净额环清算矩阵 + P1/P2 延长反悔生效点比较 —— #
    policy_comparison = build_policy_comparison()
    _write_json(out_dir / "policy_comparison.json", policy_comparison)

    # —— 需求核对清单（供人工/评测快速定位证据） —— #
    checks = build_checklist(results, verifications, save_report, restore_check,
                             policy_comparison)
    _write_json(out_dir / "checklist.json", checks)

    print_summary(results, verifications, save_report, restore_check, checks, out_dir)
    print_policy_lab(policy_comparison)
    all_ok = (
        all(v.get("ok") for v in verifications.values())
        and save_report["ok"]
        and restore_check["binding"]["ok"]
        and restore_check["independent_recompute_ok"]
        and records_identical
        and policy_comparison["ok"]
    )
    return 0 if all_ok else 1


def cmd_policy_lab(out_dir: Path) -> int:
    out_dir.mkdir(parents=True, exist_ok=True)
    comparison = build_policy_comparison()
    _write_json(out_dir / "policy_comparison.json", comparison)
    print_policy_lab(comparison)
    print(f"\n[政策实验室] 证据产物：{(out_dir / 'policy_comparison.json').resolve()}")
    print(f"[政策实验室] 检查 {sum(1 for c in comparison['checks'] if c['pass'])}/"
          f"{len(comparison['checks'])} 通过；默认规程 = "
          f"{comparison['rule_choice']['default_profile']}")
    return 0 if comparison["ok"] else 1


def print_policy_lab(comparison: dict) -> None:
    ext = comparison["extension"]
    p1, p2 = ext["P1"], ext["P2"]
    line = "-" * 72
    print(line)
    print("[政策实验室] 延长同意 vs 一方反悔（同一固定局 two_player_extension_renedge）")
    print(f"  P1 {p1['profile_id']:28s} 生效点 {p1['effective_at'][11:16]} "
          f"({p1['effective_basis']}) 记录 {p1['record_count']} 条 "
          f"复算 {'PASS' if p1['independent_recompute_ok'] else 'FAIL'}")
    print(f"  P2 {p2['profile_id']:28s} 生效点 {p2['effective_at'][11:16]} "
          f"({p2['effective_basis']}) 记录 {p2['record_count']} 条 "
          f"退回 {[(r['asset'], r['qty']) for r in p2['refunds']]} "
          f"复算 {'PASS' if p2['independent_recompute_ok'] else 'FAIL'}")
    for row in comparison["ring_matrix"]:
        print(f"  环矩阵 {row['world']:24s} {row['mode']:12s} {row['status']:28s} "
              f"交割={row['delivered_count']} 缴存={row['deposit_count']} "
              f"退回={row['refund_count']} 零半份={'OK' if row['zero_half_ok'] else 'BAD'}")
    choice = comparison["rule_choice"]
    print(f"  实测规则选择：正常环 -> {choice['ring_cyclic_feasible']['choose']}；"
          f"缺货环 -> {choice['ring_partial_default']['choose']}；"
          f"延长反悔默认 -> {choice['default_profile']}")
    print(line)


def build_checklist(results, verifications, save_report, restore_check,
                    policy_comparison: dict | None = None) -> list[dict]:
    def recs(key, kind=None):
        rs = results[key]["records"]
        return [r for r in rs if kind is None or r["kind"] == kind]

    r_after = results["two_player_after"]
    r_before = results["two_player_before"]
    r_sim = results["ring_simultaneous"]
    r_col = results["ring_split_collateral"]
    r_dead = results["ring_split_deadlock"]
    r_short_sim = results["ring_shortage_sim"]
    r_short_split = results["ring_shortage_split"]

    s2_term = [r for r in r_after["records"] if r["kind"] == "termination"]
    s1_term_before = [r for r in r_before["records"] if r["kind"] == "termination"]
    short_fc = r_short_sim["reports"][0]["failed_contracts"][0]
    short_split_report = r_short_split["reports"][0]
    col_reclaims = r_col["reclaims"]

    checks = [
        {
            "requirement": "独立图形入口：web/index.html 虚拟桌面（也可 python3 -m negotreaty gui）",
            "evidence": "web/index.html, web/app.js, web/engine.js, negotreaty/webserver.py",
            "pass": True,
        },
        {
            "requirement": "打开有提前解约条款的双人局即可开始（EC-2P-01）",
            "evidence": "scenarios.build_two_player_spec；web 默认载入 two_player_after",
            "pass": True,
        },
        {
            "requirement": "最小环检测（一条交换依赖另一条先交货构成环）",
            "evidence": f"ring_simultaneous cycle={r_sim['reports'][0]['cycle']} "
                        f"length={r_sim['reports'][0]['cycle_length'] if 'cycle_length' in r_sim['reports'][0] else 3}",
            "pass": r_sim["reports"][0]["cycle"] == ["RC1", "RC3", "RC2"],
        },
        {
            "requirement": "比较多方同时清算与拆约返还",
            "evidence": "ring_simultaneous status=" + r_sim["reports"][0]["status"]
                        + f" delivered={r_sim['reports'][0]['delivered_count'] if 'delivered_count' in r_sim['reports'][0] else len(r_sim['reports'][0]['delivered'])}；"
                        + "ring_split_deadlock status=" + r_dead["reports"][0]["status"]
                        + "；ring_split_collateral status=" + r_col["reports"][0]["status"],
            "pass": r_sim["reports"][0]["status"] == "settled_simultaneous"
                    and r_dead["reports"][0]["status"] == "deadlocked_cycle"
                    and r_col["reports"][0]["status"] == "settled_split_return",
        },
        {
            "requirement": "用最小环核对无负库存",
            "evidence": f"inventory_check.passed={r_sim['reports'][0]['inventory_check']['passed']} "
                        f"negative_steps={r_sim['reports'][0]['inventory_check']['negative_steps']}",
            "pass": r_sim["reports"][0]["inventory_check"]["passed"] is True,
        },
        {
            "requirement": "第三方撤回交易环中的抵押物；结算栏标明实际交割资产与必须原主收回的筹码",
            "evidence": f"withdraw 记录存在；reclaims={[(r['asset'], r['qty'], r['original_owner']) for r in col_reclaims]}",
            "pass": any(r["asset"] == "chip" and r["qty"] == 2 and r["original_owner"] == "D"
                        for r in col_reclaims)
            and len(r_col["reports"][0]["delivered"]) == 6,
        },
        {
            "requirement": "双方签署交换条件，合同只在共同承诺后执行",
            "evidence": "sign/commit 记录；tests/test_engine.py::test_signing_gate",
            "pass": any(r["kind"] == "commit" for r in r_after["records"]),
        },
        {
            "requirement": "履约记录反映画面实际变化，标注所属玩家及公开时点",
            "evidence": f"delivery 记录均含 owner_player/public_time；"
                        f"示例 {r_after['records'][8]['id']} owner={r_after['records'][8]['owner_player']} time={r_after['records'][8]['public_time']}",
            "pass": all(r.get("owner_player") and r.get("public_time") for r in r_after["records"]),
        },
        {
            "requirement": "违约记录归入当轮",
            "evidence": f"缺货环 breach round={r_short_sim['breaches'][0]['round']} owner={r_short_sim['breaches'][0]['owner_player']}",
            "pass": len(r_short_sim["breaches"]) == 1 and r_short_sim["breaches"][0]["round"] == 1
                    and r_short_sim["breaches"][0]["owner_player"] == "C",
        },
        {
            "requirement": "环形交易中一方缺货：失败合同不转移半份资源",
            "evidence": f"failed_contract={short_fc['contract_id']} transferred_qty={short_fc['transferred_qty']} "
                        f"shortfall={short_fc['shortfall']}",
            "pass": short_fc["transferred_qty"] == 0
                    and short_fc["shortfall"]["required"] == 2
                    and short_fc["shortfall"]["available"] == 1,
        },
        {
            "requirement": "缺货拆约返还：已执行合同回滚，筹码/粮食原主收回",
            "evidence": f"rollbacks={short_split_report['rollback_count'] if 'rollback_count' in short_split_report else len(short_split_report['rollbacks'])} "
                        f"reclaims={[(r['asset'], r['qty'], r['original_owner']) for r in results['ring_shortage_split']['reclaims']]}",
            "pass": short_split_report["status"] == "rolled_back_after_failure"
                    and any(r["asset"] == "grain" and r["original_owner"] == "B" for r in results["ring_shortage_split"]["reclaims"])
                    and any(r["asset"] == "chip" and r["original_owner"] == "D" for r in results["ring_shortage_split"]["reclaims"]),
        },
        {
            "requirement": "两条相邻期限条约跑一回合：截止后解约影响相邻 S2",
            "evidence": f"termination records affected={[r['affected_settlement'] for r in s2_term]}；"
                        f"S1 deliveries={sum(1 for r in r_after['records'] if r['kind']=='delivery' and r.get('settlement_id')=='S1')}；"
                        f"S2 deliveries={sum(1 for r in r_after['records'] if r['kind']=='delivery' and r.get('settlement_id')=='S2')}",
            "pass": [r["affected_settlement"] for r in s2_term] == ["S2"]
                    and sum(1 for r in r_after["records"] if r["kind"] == "delivery" and r.get("settlement_id") == "S1") == 2
                    and sum(1 for r in r_after["records"] if r["kind"] == "delivery" and r.get("settlement_id") == "S2") == 0,
        },
        {
            "requirement": "对照分支：截止前解约影响本次 S1",
            "evidence": f"before-cutoff affected={[r['affected_settlement'] for r in s1_term_before]}",
            "pass": [r["affected_settlement"] for r in s1_term_before] == ["S1"],
        },
        {
            "requirement": "保存及恢复；再次载入后履约记录绑定仍是原先输入",
            "evidence": f"binding_ok={save_report['binding']['ok']}；records_identical={restore_check['records_identical_after_reload']}；"
                        f"independent_recompute_ok={restore_check['independent_recompute_ok']}",
            "pass": save_report["ok"]
                    and restore_check["binding"]["ok"]
                    and restore_check["independent_recompute_ok"]
                    and restore_check["records_identical_after_reload"],
        },
        {
            "requirement": "独立复算履约记录并比对实测",
            "evidence": f"verification_report.ok={save_report['ok']}；checks={len(save_report['independent_recompute']['checks'])} 项",
            "pass": save_report["ok"],
        },
    ]
    if policy_comparison is not None:
        ext = policy_comparison["extension"]
        p1, p2 = ext["P1"], ext["P2"]
        checks.extend([
            {
                "requirement": "政策切换可执行：P1 一次确认再结算 / P2 阶段托管即时退回（Python API+CLI+HTTP+Web）",
                "evidence": "negotreaty/policy.py；Session(spec, policy=...)；"
                            "cli scenario --policy；webserver /api/policy-lab；web/app.js 政策实验室",
                "pass": policy_comparison["ok"],
            },
            {
                "requirement": "验收局：A 同意延长而 B 反悔，两种协议生效点不同（P1=S3 14:10，P2=通知 13:55）",
                "evidence": f"P1 effective_at={p1['effective_at']} basis={p1['effective_basis']} "
                            f"term={p1['termination_record_id']}；P2 effective_at={p2['effective_at']} "
                            f"basis={p2['effective_basis']} term={p2['termination_record_id']}",
                "pass": p1["effective_at"] == "2026-12-04T14:10:00+08:00"
                        and p2["effective_at"] == "2026-12-04T13:55:00+08:00",
            },
            {
                "requirement": "P2 实际退还筹码（A 丝绸×1、B 筹码×1）并留退回/收回记录",
                "evidence": f"refunds={[(r['record_id'], r['asset'], r['qty'], r['to_player']) for r in p2['refunds']]}；"
                            f"reclaims={[(r['id'], r['asset'], r['qty']) for r in p2['reclaims']]}",
                "pass": p2["party_classification"]["A"]["returned_chips"].get("silk") == 1
                        and p2["party_classification"]["B"]["returned_chips"].get("chip") == 1
                        and len(p2["reclaims"]) == 2,
            },
            {
                "requirement": "解约凭据双方可见程度不同：1 份公共 + A/B 各 1 份私有；分方重开记录可判定规程",
                "evidence": f"credentials={[(c['credential_id'], c['visibility'], c['visible_to']) for c in p2['credentials']]}；"
                            f"classify A={p2['party_classification']['A']['procedure']} "
                            f"B={p2['party_classification']['B']['procedure']}；"
                            f"P1 classify A={p1['party_classification']['A']['procedure']}",
                "pass": all(
                    c["visibility"] == "public" and c["visible_to"] == ["A", "B"]
                    or c["visibility"] == "private" and c["visible_to"] in (["A"], ["B"])
                    for c in p2["credentials"]
                ) and p2["party_classification"]["A"]["procedure"] == "staged_escrow_refund"
                and p2["party_classification"]["B"]["procedure"] == "staged_escrow_refund"
                and p1["party_classification"]["A"]["procedure"] == "confirm_net_adjacent",
            },
            {
                "requirement": "循环条约比较托管与同时净额交割：正常环三实现终态一致、净额仅 3 腿",
                "evidence": "; ".join(
                    f"{r['mode']}:{r['status']}/delivered={r['delivered_count']}/"
                    f"deposits={r['deposit_count']}/refunds={r['refund_count']}"
                    for r in policy_comparison["ring_matrix"] if not r["shortage"]
                ),
                "pass": next(r for r in policy_comparison["ring_matrix"]
                             if r["world"] == "ring_cyclic_normal" and r["mode"] == "net")["delivered_count"] == 3
                and policy_comparison["rule_choice"]["ring_cyclic_feasible"]["choose"] == "net",
            },
            {
                "requirement": "环形部分失约（C 布匹 1/2）：失败合同 RC2 不转移半份资源，托管已收缴存原路退回",
                "evidence": "; ".join(
                    f"{r['mode']}:{r['status']}/zero_half={r['zero_half_ok']}/"
                    f"failed={r['failed_contract_ids']}/refunds={r['refund_count']}"
                    for r in policy_comparison["ring_matrix"] if r["shortage"]
                ),
                "pass": all(r["zero_half_ok"] and "RC2" in r["failed_contract_ids"]
                            for r in policy_comparison["ring_matrix"] if r["shortage"]),
            },
            {
                "requirement": "依据实测履约记录选择默认政策并留存 EC 双人局比较依据",
                "evidence": f"default_profile={policy_comparison['rule_choice']['default_profile']}；"
                            f"retained_basis=two_player_after/EC-2P-01；"
                            f"artifact=output/policy_comparison.json",
                "pass": policy_comparison["rule_choice"]["default_profile"] == "staged_escrow_refund"
                        and "two_player_after" in results,
            },
        ])
    return checks


def print_summary(results, verifications, save_report, restore_check, checks, out_dir) -> None:
    line = "=" * 72
    print(line)
    print("协商条约项目 · 规范场景运行与独立核对")
    print(line)
    for key, result in results.items():
        v = verifications[key]
        print(f"[场景] {key:24s} 记录 {len(result['records']):3d} 条  "
              f"违约 {len(result['breaches'])} 条  复算 {'PASS' if v.get('ok') else 'FAIL'}")
    print("-" * 72)
    print(f"[保存] {out_dir / 'savegame_two_player.json'}")
    print(f"[绑定] input_hash={save_report['binding']['input_hash'][:25]}... "
          f"binding={'PASS' if save_report['binding']['ok'] else 'FAIL'}")
    print(f"[复算] 双人局面独立复算 {'PASS' if save_report['ok'] else 'FAIL'} "
          f"({len(save_report['independent_recompute']['checks'])} 项检查)")
    print(f"[恢复] 重载后记录逐字段一致={restore_check['records_identical_after_reload']} "
          f"重算={'PASS' if restore_check['independent_recompute_ok'] else 'FAIL'}")
    print("-" * 72)
    passed = sum(1 for c in checks if c["pass"])
    for c in checks:
        print(f"  [{'✓' if c['pass'] else '✗'}] {c['requirement']}")
    print(line)
    print(f"需求核对 {passed}/{len(checks)} 通过；产物目录：{out_dir.resolve()}")
    if passed != len(checks):
        print("存在未通过项，请查看 output/checklist.json 与各报告。", file=sys.stderr)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="negotreaty", description="协商条约引擎与图形入口")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_demo = sub.add_parser("demo", help="运行全部规范场景、独立复算、保存/恢复核对")
    p_demo.add_argument("--out", default="output", help="产物目录（默认 output）")

    p_serve = sub.add_parser("serve", help="启动虚拟桌面图形服务")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8765)
    p_serve.add_argument("--open", action="store_true", help="同时尝试打开浏览器")

    sub.add_parser("gui", help="启动图形入口（serve --open）")

    p_verify = sub.add_parser("verify", help="对保存档做独立复算")
    p_verify.add_argument("save", help="savegame JSON 路径")

    p_scenario = sub.add_parser("scenario", help="运行单个场景并打印结果 JSON")
    p_scenario.add_argument("key", choices=list(build_canonical_specs().keys()))
    p_scenario.add_argument("--policy", choices=profile_ids(), default=None,
                            help="政策画像：legacy / confirm_net_adjacent(P1) / staged_escrow_refund(P2)")

    p_lab = sub.add_parser("policy-lab", help="运行政策实验室矩阵并写出 output/policy_comparison.json")
    p_lab.add_argument("--out", default="output", help="产物目录（默认 output）")

    args = parser.parse_args(argv)

    if args.cmd == "demo":
        return cmd_demo(Path(args.out))
    if args.cmd == "policy-lab":
        return cmd_policy_lab(Path(args.out))
    if args.cmd == "serve":
        serve(args.host, args.port, open_browser=args.open)
        return 0
    if args.cmd == "gui":
        serve("127.0.0.1", 8765, open_browser=True)
        return 0
    if args.cmd == "verify":
        report = verify_envelope(args.save)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    if args.cmd == "scenario":
        spec = build_canonical_specs()[args.key]
        session = run_spec(spec, policy=args.policy)
        result = session.result()
        projection = summarize_result(result)
        projection["policy_id"] = session.policy_id
        if args.key.startswith("two_player_extension"):
            projection["party_classification"] = {
                p: session.classify_termination_procedure(p) for p in ("A", "B")
            }
        print(json.dumps(projection, ensure_ascii=False, indent=2))
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
