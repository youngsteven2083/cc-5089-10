"""协商条约引擎测试：覆盖任务中的全部关键预期。

运行：python3 -m unittest discover -s tests -v
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from negotreaty.engine import Session, run_spec
from negotreaty.scenarios import build_canonical_specs, build_two_player_spec, build_ring_spec
from negotreaty.ring import find_minimal_ring
from negotreaty.persistence import save_session, load_session, verify_binding
from negotreaty.verify import verify_result, verify_envelope, independent_two_player_expectation


SPECS = build_canonical_specs()


def run(key):
    return run_spec(SPECS[key])


class TwoPlayerAdjacentTermination(unittest.TestCase):
    def test_after_cutoff_notice_affects_next_settlement(self):
        s = run("two_player_after")
        result = s.result()
        # S1 正常交割 T1 的两条腿
        s1_deliveries = [r for r in result["records"]
                          if r["kind"] == "delivery" and r.get("settlement_id") == "S1"]
        self.assertEqual(len(s1_deliveries), 2)
        self.assertEqual(
            sorted((r["from_player"], r["to_player"], r["asset"], r["qty"]) for r in s1_deliveries),
            [("A", "B", "cloth", 2), ("B", "A", "grain", 2)],
        )
        # S2 无解约前交割：解约落在 S2
        s2_deliveries = [r for r in result["records"]
                         if r["kind"] == "delivery" and r.get("settlement_id") == "S2"]
        self.assertEqual(s2_deliveries, [])
        terms = [r for r in result["records"] if r["kind"] == "termination"]
        self.assertEqual(len(terms), 1)
        self.assertEqual(terms[0]["affected_settlement"], "S2")
        self.assertEqual(terms[0]["owner_player"], "A")
        self.assertEqual(terms[0]["transferred_qty"], 0)
        self.assertEqual(s.session_terminated_at, "S2")
        # 终态：T1 已换，T2 未动
        self.assertEqual(result["balances"]["A"], {"cloth": 0, "silk": 1, "grain": 2})
        self.assertEqual(result["balances"]["B"], {"grain": 0, "chip": 1, "cloth": 2})

    def test_before_cutoff_notice_affects_current_settlement(self):
        s = run("two_player_before")
        result = s.result()
        terms = [r for r in result["records"] if r["kind"] == "termination"]
        self.assertEqual([r["affected_settlement"] for r in terms], ["S1"])
        deliveries = [r for r in result["records"] if r["kind"] == "delivery"]
        self.assertEqual(deliveries, [])
        # S2 因会话已关闭而跳过
        skipped = [r for r in result["records"] if r["kind"] == "session_closed"]
        self.assertEqual(len(skipped), 1)
        self.assertEqual(result["balances"]["A"], {"cloth": 2, "silk": 1})
        self.assertEqual(result["balances"]["B"], {"grain": 2, "chip": 1})

    def test_independent_recompute_matches_measured(self):
        spec = SPECS["two_player_after"]
        s = run_spec(build_two_player_spec("after"))
        report = verify_result(spec, s.result())
        self.assertTrue(report["ok"], json.dumps(report, ensure_ascii=False, indent=2))
        exp = independent_two_player_expectation(spec)
        self.assertEqual(exp["terminated_at"], "S2")
        self.assertEqual([(n["by"], n["target"]) for n in exp["notices"]], [("A", "S2")])

    def test_records_carry_owner_and_public_time(self):
        s = run("two_player_after")
        for rec in s.records:
            self.assertTrue(rec["owner_player"], rec["id"])
            self.assertIn("T", rec["public_time"])
        delivery = next(r for r in s.records if r["kind"] == "delivery" and r["asset"] == "cloth")
        self.assertEqual(delivery["owner_player"], "A")
        self.assertEqual(delivery["public_time"], "2026-12-04T09:40:00+08:00")


class SigningGate(unittest.TestCase):
    def test_execution_requires_joint_commitment(self):
        spec = build_two_player_spec("after")
        s = Session(spec)
        # 只签甲方，不签乙方
        s.sign("T1", "A", "2026-12-04T09:05:00+08:00")
        report = s.settle("S1", "2026-12-04T09:40:00+08:00")
        self.assertEqual(report["status"], "blocked_not_committed")
        self.assertEqual(report["delivered"], [])
        self.assertEqual(s.ledger.balance("A", "cloth"), 2)
        self.assertEqual(s.ledger.balance("B", "grain"), 2)
        # 乙方补签后共同承诺成立，再结算即交割
        s.sign("T1", "B", "2026-12-04T09:06:00+08:00")
        self.assertTrue(s.treaty_state["T1"]["committed"])
        report2 = s.settle("S1", "2026-12-04T09:40:00+08:00")
        self.assertEqual(report2["status"], "executed")
        self.assertEqual(len(report2["delivered"]), 2)

    def test_double_sign_idempotent(self):
        spec = build_two_player_spec("after")
        s = Session(spec)
        r1 = s.sign("T1", "A", "2026-12-04T09:05:00+08:00")
        r2 = s.sign("T1", "A", "2026-12-04T09:05:00+08:00")
        self.assertEqual(r1["id"], r2["id"])


class MinimalRingAndClearing(unittest.TestCase):
    def test_minimal_ring_detection(self):
        spec = build_ring_spec("ring_simultaneous")
        ring = find_minimal_ring(spec["rings"][0]["contracts"])
        self.assertIsNotNone(ring)
        self.assertEqual(ring["length"], 3)
        self.assertEqual(set(ring["cycle"]), {"RC1", "RC2", "RC3"})

    def test_simultaneous_clearing_settles_all_and_no_negative(self):
        s = run("ring_simultaneous")
        report = s.reports["RR-01"]
        self.assertEqual(report["status"], "settled_simultaneous")
        self.assertEqual(len(report["delivered"]), 6)
        inv = report["inventory_check"]
        self.assertTrue(inv["passed"], json.dumps(inv, ensure_ascii=False)[:500])
        self.assertEqual(inv["negative_steps"], 0)
        # 终态：货物沿环交换，筹码环净额归零
        b = s.ledger.balances
        self.assertEqual(b["A"], {"silk": 0, "chip": 0, "grain": 2})
        self.assertEqual(b["B"], {"grain": 0, "chip": 0, "cloth": 2})
        self.assertEqual(b["C"], {"cloth": 0, "chip": 0, "silk": 2})
        self.assertEqual(b["D"], {"chip": 0})            # 筹码已质押入托管
        self.assertEqual(b["ESCROW_D"], {"chip": 2})    # 抵押筹码在托管账户
        self.assertTrue(s.ledger.all_non_negative())

    def test_split_deadlock_without_bridge(self):
        s = run("ring_split_deadlock")
        report = s.reports["RR-01"]
        self.assertEqual(report["status"], "deadlocked_cycle")
        self.assertEqual(report["delivered"], [])
        self.assertEqual(s.breaches, [])  # 结构死锁不是玩家违约
        deadlock_recs = [r for r in s.records if r["kind"] == "deadlock"]
        self.assertEqual(len(deadlock_recs), 1)
        # 台账停在质押后状态，无任何环交割
        self.assertEqual(s.ledger.balance("A", "chip"), 0)
        self.assertEqual(s.ledger.balance("ESCROW_D", "chip"), 2)

    def test_split_with_bridge_and_collateral_withdrawal(self):
        s = run("ring_split_collateral")
        report = s.reports["RR-01"]
        self.assertEqual(report["status"], "settled_split_return")
        self.assertEqual(len(report["delivered"]), 6)
        # 桥接已偿还，托管账户筹码恢复，随后第三方撤回
        self.assertEqual(s.ledger.balance("ESCROW_D", "chip"), 0)
        self.assertEqual(s.ledger.balance("D", "chip"), 2)
        withdrawals = [r for r in s.records if r["kind"] == "withdraw_collateral"]
        self.assertEqual(len(withdrawals), 1)
        self.assertEqual(withdrawals[0]["owner_player"], "D")
        # 结算栏：必须原主收回的筹码
        chip_reclaims = [r for r in s.reclaims if r["asset"] == "chip" and r["qty"] == 2]
        self.assertTrue(any(r["original_owner"] == "D" and r["current_holder"] == "D"
                            for r in chip_reclaims))
        # 实际交割资产六行齐备
        assets_delivered = {(d["contract_id"], d["asset"], d["qty"]) for d in report["delivered"]}
        self.assertIn(("RC1", "grain", 2), assets_delivered)
        self.assertIn(("RC2", "cloth", 2), assets_delivered)
        self.assertIn(("RC3", "silk", 2), assets_delivered)


class ShortageScenario(unittest.TestCase):
    def test_simultaneous_shortage_failed_contract_transfers_nothing(self):
        s = run("ring_shortage_sim")
        report = s.reports["RR-01"]
        self.assertEqual(report["status"], "rejected_shortage")
        self.assertEqual(report["delivered"], [])
        fc = report["failed_contracts"][0]
        self.assertEqual(fc["contract_id"], "RC2")
        self.assertEqual(fc["transferred_qty"], 0)
        self.assertEqual(fc["transferred_legs"], 0)
        self.assertEqual(fc["shortfall"]["asset"], "cloth")
        self.assertEqual(fc["shortfall"]["required"], 2)
        self.assertEqual(fc["shortfall"]["available"], 1)
        self.assertEqual(fc["shortfall"]["missing"], 1)
        # 违约归入第 1 轮、归属缺货方 C
        self.assertEqual(len(s.breaches), 1)
        self.assertEqual(s.breaches[0]["owner_player"], "C")
        self.assertEqual(s.breaches[0]["round"], 1)
        # 任何资源都没有转移（含失败合同的另一条筹码腿）
        self.assertEqual(s.ledger.balance("C", "cloth"), 1)
        self.assertEqual(s.ledger.balance("B", "chip"), 0)
        self.assertEqual(s.ledger.balance("A", "chip"), 0)
        self.assertEqual(s.ledger.balance("ESCROW_D", "chip"), 2)
        delivery_recs = [r for r in s.records if r["kind"] == "delivery"]
        self.assertEqual(delivery_recs, [])

    def test_split_shortage_rolls_back_and_returns_to_original_owners(self):
        s = run("ring_shortage_split")
        report = s.reports["RR-01"]
        self.assertEqual(report["status"], "rolled_back_after_failure")
        fc = report["failed_contracts"][0]
        self.assertEqual(fc["contract_id"], "RC2")
        self.assertEqual(fc["transferred_qty"], 0)  # 失败合同不转移半份
        # RC1 曾执行但被全额冲销
        self.assertGreaterEqual(report["rollback_count"] if "rollback_count" in report else len(report["rollbacks"]), 3)
        reversal_kinds = [r for r in s.records if r["kind"] == "reversal"]
        self.assertEqual(len(reversal_kinds), 3)  # 两条 RC1 腿 + 一笔桥接
        # 终态回到质押后状态
        self.assertEqual(s.ledger.balance("B", "grain"), 2)   # 粮食原主 B 收回
        self.assertEqual(s.ledger.balance("A", "silk"), 2)
        self.assertEqual(s.ledger.balance("C", "cloth"), 1)
        self.assertEqual(s.ledger.balance("ESCROW_D", "chip"), 2)  # 抵押筹码回到 D 的托管
        self.assertEqual(s.ledger.balance("A", "chip"), 0)
        self.assertEqual(s.ledger.balance("B", "chip"), 0)
        # 返还清单：粮食归 B、抵押筹码归 D
        owners = {(r["asset"], r["qty"], r["original_owner"]) for r in s.reclaims}
        self.assertIn(("grain", 2, "B"), owners)
        self.assertIn(("chip", 2, "D"), owners)
        # 违约仍归当轮 C
        self.assertEqual(s.breaches[0]["owner_player"], "C")
        self.assertEqual(s.breaches[0]["round"], 1)


class PersistenceAndBinding(unittest.TestCase):
    def test_save_reload_records_bind_original_input(self):
        s = run("two_player_after")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "save.json"
            info = save_session(s, path)
            self.assertTrue(Path(info["path"]).exists())
            envelope = json.loads(path.read_text(encoding="utf-8"))
            binding = verify_binding(envelope)
            self.assertTrue(binding["ok"], json.dumps(binding, ensure_ascii=False, indent=2))

            restored = load_session(path)
            self.assertEqual(restored.input_hash, s.input_hash)
            self.assertEqual(restored.records, s.records)
            report = verify_envelope(path)
            self.assertTrue(report["ok"], json.dumps(report, ensure_ascii=False, indent=2)[:2000])

    def test_savegame_artifact_matches_demo_output(self):
        path = Path(__file__).resolve().parent.parent / "output" / "savegame_two_player.json"
        if not path.exists():
            self.skipTest("先运行 python3 -m negotreaty demo 生成 output/savegame_two_player.json")
        report = verify_envelope(path)
        self.assertTrue(report["ok"])
        restored = load_session(path)
        self.assertEqual(len(restored.records), 12)
        self.assertEqual(restored.records[-1]["affected_settlement"], "S2")


class AllScenariosIndependentAudit(unittest.TestCase):
    def test_every_canonical_result_passes_independent_verification(self):
        for key, spec in SPECS.items():
            with self.subTest(key=key):
                s = run_spec(spec)
                report = verify_result(spec, s.result())
                self.assertTrue(report["ok"], f"{key}: {json.dumps(report, ensure_ascii=False)[:1200]}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
