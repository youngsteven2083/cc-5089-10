"""政策画像 P1/P2 与政策实验室证据合同的 Python 权威测试。

覆盖：
- resolve_policy 的 id/dict/默认回退/未知画像；
- 固定验收局 two_player_extension_renedge 上 P1/P2 的记录合同、生效点、
  不对称凭据、分方规程判定与零半份；
- 环形世界六行矩阵（三种清算 × 正常/缺货）与 output/policy_comparison.json
  的确定性一致；
- CLI policy-lab / scenario --policy 与本地 HTTP /api/policy-lab 路由。

运行：python3 -m unittest discover -s tests -t . -v
"""

import json
import os
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from negotreaty.engine import Session  # noqa: E402
from negotreaty.policy import (  # noqa: E402
    DEFAULT_COMPARISON_PROFILE,
    POLICY_CONFIRM_NET,
    POLICY_LEGACY,
    POLICY_PROFILES,
    POLICY_STAGED_ESCROW,
    profile_ids,
    resolve_policy,
)
from negotreaty.policy_lab import build_policy_comparison  # noqa: E402
from negotreaty.scenarios import (  # noqa: E402
    EXT_RENEDGE_KEY,
    build_extension_renedge_spec,
    build_ring_world_spec,
)
from negotreaty.verify import audit_records, verify_result  # noqa: E402
from negotreaty.webserver import TreatyHandler  # noqa: E402

RENEDGE_TIME = "2026-12-04T13:55:00+08:00"
S3_TIME = "2026-12-04T14:10:00+08:00"
ARTIFACT = ROOT / "output" / "policy_comparison.json"


def run_extension(profile):
    spec = build_extension_renedge_spec()
    session = Session(spec, policy=profile).run_script()
    return spec, session


def nonzero_balances(balances):
    out = {}
    for owner, assets in balances.items():
        kept = {a: q for a, q in assets.items() if int(q) != 0}
        if kept:
            out[owner] = kept
    return out


class PolicyResolutionTests(unittest.TestCase):
    def test_profile_catalog(self):
        self.assertEqual(profile_ids(), [POLICY_LEGACY, POLICY_CONFIRM_NET, POLICY_STAGED_ESCROW])
        self.assertEqual(DEFAULT_COMPARISON_PROFILE, POLICY_STAGED_ESCROW)
        self.assertEqual(POLICY_PROFILES[POLICY_CONFIRM_NET]["termination"], "adjacent_settlement")
        self.assertTrue(POLICY_PROFILES[POLICY_STAGED_ESCROW]["staging"])
        self.assertFalse(POLICY_PROFILES[POLICY_CONFIRM_NET]["staging"])
        self.assertTrue(POLICY_PROFILES[POLICY_CONFIRM_NET]["credentials"])

    def test_resolve_id_and_spec_default_and_legacy_fallback(self):
        self.assertEqual(resolve_policy(POLICY_CONFIRM_NET)["id"], POLICY_CONFIRM_NET)
        spec = {"default_policy": POLICY_STAGED_ESCROW}
        self.assertEqual(resolve_policy(None, spec)["id"], POLICY_STAGED_ESCROW)
        self.assertEqual(resolve_policy(None, {})["id"], POLICY_LEGACY)
        self.assertEqual(resolve_policy(None)["id"], POLICY_LEGACY)

    def test_unknown_explicit_id_raises(self):
        with self.assertRaises(ValueError):
            resolve_policy("does-not-exist")

    def test_dict_gets_custom_id_and_returns_independent_copy(self):
        profile = resolve_policy({"id": "x", "staging": True})
        self.assertEqual(profile["id"], "x")
        profile["staging"] = False
        again = resolve_policy({"staging": True})
        self.assertEqual(again["id"], "custom")
        self.assertTrue(again["staging"])
        self.assertIsNot(resolve_policy(POLICY_CONFIRM_NET), POLICY_PROFILES[POLICY_CONFIRM_NET])


class ExtensionP1Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.spec, cls.session = run_extension(POLICY_CONFIRM_NET)
        cls.result = cls.session.result()
        cls.records = cls.result["records"]

    def test_spec_is_fixed_acceptance_fixture(self):
        self.assertEqual(self.spec["key"], EXT_RENEDGE_KEY)
        self.assertEqual(self.spec["spec_version"], "1.1")
        self.assertEqual(self.spec["default_policy"], POLICY_CONFIRM_NET)
        self.assertEqual(self.session.policy_id, POLICY_CONFIRM_NET)

    def test_record_contract_17(self):
        self.assertEqual(len(self.records), 17)
        kinds = {}
        for r in self.records:
            kinds[r["kind"]] = kinds.get(r["kind"], 0) + 1
        self.assertEqual(kinds["extension_consent"], 2)
        self.assertEqual(kinds["stage_deferred"], 2)
        self.assertEqual(kinds["exit_credential"], 3)
        self.assertEqual(kinds["termination"], 1)
        self.assertEqual(kinds["delivery"], 2)
        self.assertNotIn("escrow_deposit", kinds)
        self.assertNotIn("escrow_refund", kinds)
        self.assertEqual([r["seq"] for r in self.records], list(range(1, 18)))

    def test_stage_deferred_records_marked_not_applied(self):
        deferred = [r for r in self.records if r["kind"] == "stage_deferred"]
        self.assertEqual([r["public_time"] for r in deferred],
                         ["2026-12-04T13:50:00+08:00", "2026-12-04T13:51:00+08:00"])
        self.assertTrue(all(r.get("applied") is False for r in deferred))

    def test_termination_effective_at_s3_1410_adjacent_rule(self):
        term = [r for r in self.records if r["kind"] == "termination" and r.get("treaty_id") == "TE2"][0]
        self.assertEqual(term["effective_at"], S3_TIME)
        self.assertEqual(term["effective_basis"], "adjacent_settlement_cutoff_rule")
        self.assertEqual(term["procedure"], POLICY_CONFIRM_NET)
        self.assertEqual(term["affected_settlement"], "S3")
        self.assertEqual(term.get("transferred_qty"), 0)
        notice = [r for r in self.records if r["kind"] == "termination_notice"
                  and r.get("treaty_id") == "TE2"][0]
        self.assertEqual(notice["public_time"], RENEDGE_TIME)
        self.assertEqual(notice["resolved_settlement"], "S3")

    def test_s1_shared_completion_two_legs(self):
        legs = [(r["from_player"], r["to_player"], r["asset"], r["qty"])
                for r in self.records if r["kind"] == "delivery" and r.get("settlement_id") == "S1"]
        self.assertEqual(sorted(legs), [("A", "B", "cloth", 2), ("B", "A", "grain", 2)])
        s3 = [rp for rp in self.result["reports"] if rp.get("settlement_id") == "S3"][0]
        self.assertEqual(s3["status"], "termination_settlement")
        self.assertEqual(len(s3["delivered"]), 0)

    def test_asymmetric_credentials(self):
        creds = [r for r in self.records if r["kind"] == "exit_credential"]
        by_id = {r["credential_id"]: r for r in creds}
        self.assertEqual(set(by_id), {"XCR-001-PUB", "XCR-002-PRV-A", "XCR-003-PRV-B"})
        pub = by_id["XCR-001-PUB"]
        self.assertEqual(pub["visibility"], "public")
        self.assertEqual(pub["visible_to"], ["A", "B"])
        self.assertEqual(pub["credential_scope"], "joint_exit_certificate")
        self.assertEqual(by_id["XCR-002-PRV-A"]["visibility"], "private")
        self.assertEqual(by_id["XCR-002-PRV-A"]["visible_to"], ["A"])
        self.assertEqual(by_id["XCR-003-PRV-B"]["visible_to"], ["B"])
        self.assertTrue(all(r["effective_at"] == S3_TIME for r in creds))

    def test_party_classifiers_see_p1_and_lock_counterpart_receipt(self):
        view_a = self.session.classify_termination_procedure("A")
        view_b = self.session.classify_termination_procedure("B")
        self.assertEqual(view_a["procedure"], POLICY_CONFIRM_NET)
        self.assertEqual(view_b["procedure"], POLICY_CONFIRM_NET)
        self.assertEqual(view_a["returned_chips"], {})
        self.assertEqual(view_b["returned_chips"], {})
        self.assertEqual([c["credential_id"] for c in view_a["locked_credentials"]], ["XCR-003-PRV-B"])
        self.assertEqual([c["credential_id"] for c in view_b["locked_credentials"]], ["XCR-002-PRV-A"])
        self.assertTrue(view_a["conditions"] and view_b["conditions"])
        self.assertIn("visible_text_and_actual_returned_chips", view_a["rule"])

    def test_audit_and_independent_recompute_pass(self):
        audit = audit_records(self.spec, self.records, self.result["balances"])
        self.assertTrue(audit["replay_ok"], audit["replay_errors"])
        self.assertTrue(audit["non_negative"])
        self.assertTrue(audit["balance_match_measured"])
        self.assertTrue(audit["all_conserved"])
        report = verify_result(self.spec, self.result)
        self.assertTrue(report["ok"], json.dumps(report, ensure_ascii=False)[:800])

    def test_final_balances(self):
        self.assertEqual(self.result["balances"]["A"],
                         {"cloth": 0, "silk": 1, "grain": 2})
        self.assertEqual(self.result["balances"]["B"],
                         {"grain": 0, "chip": 1, "cloth": 2})


class ExtensionP2Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.spec, cls.session = run_extension(POLICY_STAGED_ESCROW)
        cls.result = cls.session.result()
        cls.records = cls.result["records"]

    def test_record_contract_20(self):
        self.assertEqual(len(self.records), 20)
        kinds = {}
        for r in self.records:
            kinds[r["kind"]] = kinds.get(r["kind"], 0) + 1
        self.assertEqual(kinds["escrow_deposit"], 2)
        self.assertEqual(kinds["escrow_refund"], 2)
        self.assertEqual(kinds["exit_credential"], 3)
        self.assertEqual(kinds["session_closed"], 1)
        self.assertEqual([r["seq"] for r in self.records], list(range(1, 21)))

    def test_staged_deposits_into_escrow_te2(self):
        deposits = [r for r in self.records if r["kind"] == "escrow_deposit"]
        self.assertEqual([(r["from_player"], r["asset"], r["qty"], r["public_time"]) for r in deposits],
                         [("A", "silk", 1, "2026-12-04T13:50:00+08:00"),
                          ("B", "chip", 1, "2026-12-04T13:51:00+08:00")])
        self.assertTrue(all(r["escrow"] == "ESCROW_TE2" and r.get("revocable") for r in deposits))

    def test_immediate_refunds_link_reversal_and_reclaims(self):
        refunds = [r for r in self.records if r["kind"] == "escrow_refund"]
        self.assertEqual([(r["asset"], r["qty"], r["to_player"], r["public_time"]) for r in refunds],
                         [("silk", 1, "A", RENEDGE_TIME), ("chip", 1, "B", RENEDGE_TIME)])
        deposit_ids = {r["id"] for r in self.records if r["kind"] == "escrow_deposit"}
        self.assertEqual({r["reverses_record_id"] for r in refunds}, deposit_ids)
        reclaims = self.result["reclaims"]
        self.assertEqual([(r["id"], r["asset"], r["qty"], r["original_owner"], r["source"])
                          for r in reclaims],
                         [("RCL-001", "silk", 1, "A", "staged_escrow_refund"),
                          ("RCL-002", "chip", 1, "B", "staged_escrow_refund")])
        self.assertEqual([r.get("related_record_id") for r in reclaims],
                         [refunds[0]["id"], refunds[1]["id"]])

    def test_termination_effective_at_notice_1355(self):
        term = [r for r in self.records if r["kind"] == "termination" and r.get("treaty_id") == "TE2"][0]
        self.assertEqual(term["effective_at"], RENEDGE_TIME)
        self.assertEqual(term["effective_basis"], "escrow_refund_immediate")
        self.assertEqual(term["procedure"], POLICY_STAGED_ESCROW)
        self.assertEqual(term.get("transferred_qty"), 0)

    def test_s3_skipped_report_carries_early_exit_at(self):
        s3 = [rp for rp in self.result["reports"] if rp.get("settlement_id") == "S3"][0]
        self.assertEqual(s3["status"], "skipped_early_refund_exit")
        self.assertEqual(s3["early_exit_at"], RENEDGE_TIME)
        self.assertEqual(len(s3["delivered"]), 0)
        closed = [r for r in self.records if r["kind"] == "session_closed"]
        self.assertEqual(len(closed), 1)
        self.assertEqual(closed[0]["settlement_id"], "S3")

    def test_credentials_issued_at_notice_with_asymmetric_visibility(self):
        creds = {r["credential_id"]: r for r in self.records if r["kind"] == "exit_credential"}
        self.assertEqual(creds["XCR-001-PUB"]["visibility"], "public")
        self.assertEqual(creds["XCR-001-PUB"]["visible_to"], ["A", "B"])
        self.assertEqual(creds["XCR-002-PRV-A"]["visible_to"], ["A"])
        self.assertEqual(creds["XCR-003-PRV-B"]["visible_to"], ["B"])
        self.assertTrue(all(r["effective_at"] == RENEDGE_TIME for r in creds.values()))

    def test_party_classifiers_use_text_and_actual_returned_chips(self):
        view_a = self.session.classify_termination_procedure("A")
        view_b = self.session.classify_termination_procedure("B")
        self.assertEqual(view_a["procedure"], POLICY_STAGED_ESCROW)
        self.assertEqual(view_b["procedure"], POLICY_STAGED_ESCROW)
        self.assertEqual(view_a["returned_chips"], {"silk": 1})
        self.assertEqual(view_b["returned_chips"], {"chip": 1})
        self.assertEqual(len(view_a["returned_lines"]), 1)
        self.assertEqual(len(view_b["returned_lines"]), 1)
        self.assertEqual([c["credential_id"] for c in view_a["locked_credentials"]], ["XCR-003-PRV-B"])
        self.assertEqual([c["credential_id"] for c in view_b["locked_credentials"]], ["XCR-002-PRV-A"])
        self.assertEqual(view_a["balance_after"], self.result["balances"]["A"])
        self.assertEqual(view_b["balance_after"], self.result["balances"]["B"])

    def test_audit_recompute_and_final_balances_equal_p1_end_state(self):
        audit = audit_records(self.spec, self.records, self.result["balances"])
        self.assertTrue(audit["replay_ok"], audit["replay_errors"])
        self.assertTrue(audit["all_conserved"])
        self.assertTrue(verify_result(self.spec, self.result)["ok"])
        self.assertEqual(self.result["balances"]["A"], {"cloth": 0, "silk": 1, "grain": 2})
        self.assertEqual(self.result["balances"]["B"], {"grain": 0, "chip": 1, "cloth": 2})
        escrow = self.result["balances"]["ESCROW_TE2"]
        self.assertEqual(sum(escrow.values()), 0)


class PolicyComparisonArtifactTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lab = build_policy_comparison()
        cls.rows = cls.lab["ring_matrix"]

    def test_contract_ok_with_20_checks_all_passing(self):
        self.assertEqual(self.lab["schema"], "negotreaty-policy-comparison/v1")
        self.assertTrue(self.lab["ok"])
        self.assertEqual(len(self.lab["checks"]), 20)
        self.assertTrue(all(c["pass"] for c in self.lab["checks"]))

    def test_fresh_build_matches_committed_artifact(self):
        if not ARTIFACT.exists():
            self.skipTest("output/policy_comparison.json 不存在（先运行 python3 -m negotreaty policy-lab）")
        on_disk = json.loads(ARTIFACT.read_text(encoding="utf-8"))
        self.assertEqual(self.lab, on_disk)

    def test_p1_p2_sections_share_input_hash_and_measured_choice(self):
        p1 = self.lab["extension"]["P1"]
        p2 = self.lab["extension"]["P2"]
        self.assertEqual(p1["input_hash"], p2["input_hash"])
        self.assertEqual(p1["record_count"], 17)
        self.assertEqual(p2["record_count"], 20)
        self.assertEqual(p1["effective_at"], S3_TIME)
        self.assertEqual(p2["effective_at"], RENEDGE_TIME)
        choice = self.lab["rule_choice"]
        self.assertEqual(choice["default_profile"], POLICY_STAGED_ESCROW)
        self.assertEqual(choice["two_player_extension_renedge"]["effective_point_delay_minutes"], 75)
        self.assertEqual(choice["two_player_extension_renedge"]["retained_comparison_basis"]["key"],
                         "two_player_after")

    def test_ring_matrix_six_rows_and_zero_half(self):
        self.assertEqual(len(self.rows), 6)
        by_key = {(r["shortage"], r["mode"]): r for r in self.rows}
        self.assertEqual(set(by_key), {(False, m) for m in ("simultaneous", "net", "escrow")}
                        | {(True, m) for m in ("simultaneous", "net", "escrow")})
        for row in self.rows:
            self.assertTrue(row["audit_ok"])
            self.assertTrue(row["zero_half_ok"])
        for mode in ("simultaneous", "net", "escrow"):
            row = by_key[(True, mode)]
            self.assertEqual(row["failed_contract_ids"], ["RC2"])
            self.assertEqual([f["contract_id"] for f in row["failed_contracts"]], ["RC2"])
            fc = row["failed_contracts"][0]
            self.assertEqual((fc["transferred_qty"], fc["transferred_legs"]), (0, 0))
            self.assertEqual(fc["shortfall"], {"asset": "cloth", "required": 2, "available": 1, "missing": 1})

    def test_normal_three_modes_same_normalized_final_balances(self):
        def by_key(rows, shortage, mode):
            return next(r for r in rows if r["shortage"] == shortage and r["mode"] == mode)

        norm = {m: nonzero_balances(by_key(self.rows, False, m)["player_balances"])
                for m in ("simultaneous", "net", "escrow")}
        expected = {"A": {"grain": 2}, "B": {"cloth": 2}, "C": {"silk": 2}}
        self.assertEqual(norm, {m: expected for m in norm})
        sim, net, esc = (by_key(self.rows, False, m) for m in ("simultaneous", "net", "escrow"))
        self.assertEqual((sim["status"], sim["delivered_count"]), ("settled_simultaneous", 6))
        self.assertEqual((net["status"], net["delivered_count"]), ("settled_net", 3))
        self.assertEqual((esc["status"], esc["delivered_count"], esc["deposit_count"], esc["refund_count"]),
                         ("settled_escrow", 3, 3, 0))
        self.assertEqual(esc["escrow_account"], "ESCROW_RUN_01")
        self.assertEqual(esc["escrow_balance_after"], {"grain": 0, "silk": 0, "cloth": 0})

    def test_shortage_escrow_collects_deposits_and_refunds_all(self):
        row = next(r for r in self.rows if r["shortage"] and r["mode"] == "escrow")
        self.assertEqual(row["status"], "rejected_escrow_refunded")
        self.assertEqual((row["delivered_count"], row["deposit_count"], row["refund_count"]), (0, 2, 2))
        self.assertEqual(row["escrow_balance_after"], {"grain": 0, "silk": 0})
        for mode in ("simultaneous", "net"):
            r = next(x for x in self.rows if x["shortage"] and x["mode"] == mode)
            self.assertEqual(r["status"], "rejected_shortage")
            self.assertEqual((r["delivered_count"], r["deposit_count"], r["refund_count"]), (0, 0, 0))

    def test_ring_world_builder_shortage_shape(self):
        normal = build_ring_world_spec(False)
        short = build_ring_world_spec(True)
        self.assertEqual(normal["initial_inventory"]["C"]["cloth"], 2)
        self.assertEqual(short["initial_inventory"]["C"]["cloth"], 1)
        self.assertEqual(normal["input_provenance"]["source"], "内置固定练习局面（无外部数据）")
        self.assertEqual(short["input_provenance"]["shortage_cloth_C"], 1)


def _run_cli(*args):
    env = dict(os.environ, PYTHONPATH=str(ROOT))
    return subprocess.run(
        [sys.executable, "-m", "negotreaty", *args],
        cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=120,
    )


class PolicyCliTests(unittest.TestCase):
    def test_cli_policy_lab_writes_and_reports_20_of_20(self):
        proc = _run_cli("policy-lab")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("20/20", proc.stdout)
        data = json.loads(ARTIFACT.read_text(encoding="utf-8"))
        self.assertTrue(data["ok"])
        self.assertEqual(sum(1 for c in data["checks"] if c["pass"]), 20)

    def test_cli_scenario_extension_p2_projection(self):
        proc = _run_cli("scenario", EXT_RENEDGE_KEY, "--policy", POLICY_STAGED_ESCROW)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        projection = json.loads(proc.stdout)
        self.assertEqual(projection["policy_id"], POLICY_STAGED_ESCROW)
        self.assertEqual(len(projection["records"]), 20)
        self.assertEqual(projection["party_classification"]["B"]["returned_chips"], {"chip": 1})

    def test_cli_scenario_rejects_unknown_policy(self):
        proc = _run_cli("scenario", EXT_RENEDGE_KEY, "--policy", "bogus")
        self.assertNotEqual(proc.returncode, 0)


class PolicyHttpApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), TreatyHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def _get(self, path):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    def test_health_and_specs(self):
        status, health = self._get("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        _, specs = self._get("/api/specs")
        self.assertIn(EXT_RENEDGE_KEY, specs["keys"])
        self.assertIn("two_player_after", specs["keys"])

    def test_policy_lab_endpoint(self):
        _, data = self._get("/api/policy-lab")
        self.assertTrue(data["ok"])
        self.assertEqual(data["comparison"]["schema"], "negotreaty-policy-comparison/v1")
        self.assertEqual(len(data["comparison"]["checks"]), 20)

    def test_scenario_endpoint_default_p1_and_p2_query(self):
        _, p1 = self._get(f"/api/scenario/{EXT_RENEDGE_KEY}")
        self.assertTrue(p1["ok"])
        self.assertEqual(p1["policy_id"], POLICY_CONFIRM_NET)
        self.assertTrue(p1["verification"]["ok"])
        self.assertEqual(len(p1["summary"]["records"]), 17)

        _, p2 = self._get(f"/api/scenario/{EXT_RENEDGE_KEY}?policy={POLICY_STAGED_ESCROW}")
        self.assertEqual(p2["policy_id"], POLICY_STAGED_ESCROW)
        self.assertTrue(p2["verification"]["ok"])
        self.assertEqual(len(p2["summary"]["records"]), 20)
        s3 = next(rp for rp in p2["result"]["reports"] if rp.get("settlement_id") == "S3")
        self.assertEqual(s3["status"], "skipped_early_refund_exit")
        self.assertEqual(s3["early_exit_at"], RENEDGE_TIME)

    def test_unknown_policy_returns_400(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/scenario/{EXT_RENEDGE_KEY}?policy=nope")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=10)
        self.assertEqual(ctx.exception.code, 400)


if __name__ == "__main__":
    unittest.main(verbosity=2)
