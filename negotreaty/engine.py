"""协商条约引擎：签署门控、回合结算、交易环清算、解约裁决与履约记录。

同一份语义在 web/engine.js 中有独立 JS 移植，供图形入口离线运行；
tests/js_parity.cjs 对两边的规范化结果做比对。
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from .ledger import Ledger
from .model import TreatyError, digest, parse_time
from .ring import find_minimal_ring, ring_legs, verify_minimal_ring_inventory


class Session:
    """一次协商条约局面的完整运行时。

    所有方法都修改本会话的台账与记录；run_spec(spec) 按 spec.script
    确定性地跑完一个规范局面。
    """

    def __init__(self, spec: dict):
        self.spec = spec
        self.input_hash = digest(spec)
        players = spec.get("players", [])
        self.player_names = {p["id"]: p.get("name", p["id"]) for p in players}
        self.asset_names = {a["id"]: a.get("name", a["id"]) for a in spec.get("assets", [])}

        initial = deepcopy(spec.get("initial_inventory", {}))
        for acct in spec.get("accounts", []):
            initial.setdefault(acct["id"], {})
        self.ledger = Ledger(initial)

        self.treaties = {t["id"]: t for t in spec.get("treaties", [])}
        self.settlements_def = {s["id"]: s for s in spec.get("settlements", [])}
        self.rings_def = {r["id"]: r for r in spec.get("rings", [])}
        self.collateral_def = {c["id"]: c for c in spec.get("collateral", [])}

        self.treaty_state: dict[str, dict] = {
            tid: {"signatures": {}, "committed": False, "committed_at": None, "status": "draft"}
            for tid in self.treaties
        }
        self.settlement_state: dict[str, dict] = {}
        self.collateral_state: dict[str, dict] = {
            cid: {"pledged": False, "withdrawn": False} for cid in self.collateral_def
        }
        self.notices: list[dict] = []
        self.records: list[dict] = []
        self.breaches: list[dict] = []
        self.reclaims: list[dict] = []
        self.reports: dict[str, dict] = {}
        self.ring_run_count = 0
        self.seq = 0
        self.session_terminated_at: str | None = None
        self._reclaim_seq = 0

    # ------------------------------------------------------------------ #
    # 记录
    # ------------------------------------------------------------------ #

    def player_name(self, pid: str) -> str:
        return self.player_names.get(pid, pid)

    def asset_name(self, aid: str) -> str:
        return self.asset_names.get(aid, aid)

    def add_record(
        self,
        kind: str,
        owner_player: str,
        public_time: str,
        title: str,
        round_no: int = 1,
        **fields: Any,
    ) -> dict:
        self.seq += 1
        rec: dict[str, Any] = {
            "id": f"REC-{self.seq:04d}",
            "seq": self.seq,
            "kind": kind,
            "round": round_no,
            "owner_player": owner_player,
            "owner_name": self.player_name(owner_player) if owner_player in self.player_names else "系统",
            "public_time": public_time,
            "title": title,
            "input_hash": self.input_hash,
        }
        for key, value in fields.items():
            if value is not None:
                rec[key] = value
        rec["record_digest"] = digest(
            {k: v for k, v in rec.items() if k != "record_digest"}
        )
        self.records.append(rec)
        return rec

    def add_reclaim(self, public_time: str, line: dict) -> dict:
        self._reclaim_seq += 1
        item = {
            "id": f"RCL-{self._reclaim_seq:03d}",
            "public_time": public_time,
            "asset": line["asset"],
            "asset_name": self.asset_name(line["asset"]),
            "qty": int(line["qty"]),
            "original_owner": line["original_owner"],
            "original_owner_name": self.player_name(line["original_owner"]),
            "current_holder": line["current_holder"],
            "reason": line["reason"],
            "related_record_id": line.get("related_record_id"),
            "source": line.get("source", "settlement"),
        }
        self.reclaims.append(item)
        return item

    # ------------------------------------------------------------------ #
    # 签署与共同承诺门控
    # ------------------------------------------------------------------ #

    def sign(self, treaty_id: str, player: str, public_time: str) -> dict:
        treaty = self.treaties.get(treaty_id)
        if treaty is None:
            raise TreatyError(f"未知条约：{treaty_id}")
        if player not in treaty["parties"]:
            raise TreatyError(f"玩家 {player} 不是条约 {treaty_id} 的当事方")
        state = self.treaty_state[treaty_id]
        if player in state["signatures"]:
            return next(r for r in self.records if r.get("signature_player") == player
                        and r.get("treaty_id") == treaty_id and r["kind"] == "sign")
        state["signatures"][player] = public_time
        rec = self.add_record(
            "sign", player, public_time,
            f"{self.player_name(player)} 签署《{treaty['title']}》交换条件",
            treaty_id=treaty_id, signature_player=player,
        )
        if set(state["signatures"]) == set(treaty["parties"]):
            state["committed"] = True
            state["committed_at"] = max(state["signatures"].values())
            state["status"] = "committed"
            self.add_record(
                "commit", "SYSTEM", state["committed_at"],
                f"《{treaty['title']}》获双方共同承诺，合同成立并进入可履行状态",
                treaty_id=treaty_id,
                signers=[
                    {"player": p, "time": t} for p, t in state["signatures"].items()
                ],
            )
        return rec

    # ------------------------------------------------------------------ #
    # 提前解约与相邻生效期限裁决
    # ------------------------------------------------------------------ #

    def resolve_termination_target(self, notice_time: str) -> str | None:
        """条款规则：通知影响“截止时间不早于送达时间”的第一次结算。

        截止前送达 -> 本次结算；错过本次截止 -> 顺延到相邻的下一期限结算。
        """
        t = parse_time(notice_time)
        candidates = sorted(
            self.settlements_def.values(), key=lambda s: parse_time(s["cutoff_time"])
        )
        for s in candidates:
            if parse_time(s["cutoff_time"]) >= t:
                return s["id"]
        return None

    def deliver_termination_notice(self, treaty_id: str, by: str, public_time: str) -> dict:
        treaty = self.treaties.get(treaty_id)
        if treaty is None:
            raise TreatyError(f"未知条约：{treaty_id}")
        clause = treaty.get("early_termination") or {}
        target = self.resolve_termination_target(public_time)
        notice = {
            "id": f"NTC-{len(self.notices) + 1:03d}",
            "treaty_id": treaty_id,
            "by": by,
            "time": public_time,
            "resolved_settlement": target,
            "rule": clause.get("rule", "first_settlement_with_cutoff_at_or_after_notice"),
        }
        self.notices.append(notice)
        return self.add_record(
            "termination_notice", by, public_time,
            f"{self.player_name(by)} 就《{treaty['title']}》送达提前解约通知",
            treaty_id=treaty_id,
            notice_id=notice["id"],
            resolved_settlement=target,
            clause_id=clause.get("clause_id"),
            resolution=(
                f"按条款 {clause.get('clause_id', 'EC')}：该通知影响结算 {target}"
                if target
                else "通知晚于全部结算截止，无可影响的结算"
            ),
        )

    # ------------------------------------------------------------------ #
    # 结算（双人条约 / 相邻期限）
    # ------------------------------------------------------------------ #

    def settle(self, settlement_id: str, public_time: str | None = None) -> dict:
        sdef = self.settlements_def.get(settlement_id)
        if sdef is None:
            raise TreatyError(f"未知结算：{settlement_id}")
        when = public_time or sdef.get("settle_time") or sdef["cutoff_time"]
        round_no = sdef.get("round", 1)
        runtime = {
            "id": settlement_id,
            "period": sdef.get("period"),
            "cutoff_time": sdef["cutoff_time"],
            "settle_time": when,
            "status": "pending",
            "treaty_ids": list(sdef.get("treaty_ids", [])),
            "delivered": [],
            "reclaims": [],
            "breach_ids": [],
        }
        self.settlement_state[settlement_id] = runtime

        targeting = [n for n in self.notices if n["resolved_settlement"] == settlement_id]

        if self.session_terminated_at and self._settlement_order_index(self.session_terminated_at) < self._settlement_order_index(settlement_id):
            runtime["status"] = "skipped_session_terminated"
            self.add_record(
                "settlement", "SYSTEM", when,
                f"结算 {settlement_id} 跳过：提前解约已在前序结算 {self.session_terminated_at} 生效，本回合会话关闭",
                settlement_id=settlement_id, status=runtime["status"], round_no=round_no,
            )
            for tid in runtime["treaty_ids"]:
                tstate = self.treaty_state[tid]
                tstate["status"] = "skipped_session_terminated"
                self.add_record(
                    "session_closed", "SYSTEM", when,
                    f"《{self.treaties[tid]['title']}》随会话关闭不再履行（零交割）",
                    treaty_id=tid, settlement_id=settlement_id, round_no=round_no,
                )
            report = self._finalize_settlement_report(runtime)
            self.reports[settlement_id] = report
            return report

        if targeting:
            notice = sorted(targeting, key=lambda n: n["time"])[0]
            self.session_terminated_at = settlement_id
            runtime["status"] = "termination_settlement"
            self.add_record(
                "settlement", "SYSTEM", when,
                f"结算 {settlement_id} 按提前解约条款处理：解约在本次结算生效",
                settlement_id=settlement_id, status=runtime["status"],
                notice_id=notice["id"], round_no=round_no,
            )
            for tid in runtime["treaty_ids"]:
                treaty = self.treaties[tid]
                self.treaty_state[tid]["status"] = "terminated"
                self.add_record(
                    "termination", notice["by"], when,
                    f"提前解约生效于 {settlement_id}：《{treaty['title']}》待履行交换条件取消，不发生交割",
                    treaty_id=tid, settlement_id=settlement_id,
                    affected_settlement=settlement_id, notice_id=notice["id"],
                    clause_id=treacy_clause_id(treaty),
                    transferred_qty=0, round_no=round_no,
                )
            report = self._finalize_settlement_report(runtime)
            self.reports[settlement_id] = report
            return report

        runtime["status"] = "executed"
        self.add_record(
            "settlement", "SYSTEM", when,
            f"结算 {settlement_id} 开始：按已共同承诺的交换条件履行",
            settlement_id=settlement_id, status="settling", round_no=round_no,
        )

        for tid in runtime["treaty_ids"]:
            treaty = self.treaties[tid]
            tstate = self.treaty_state[tid]
            if not tstate["committed"]:
                tstate["status"] = "blocked_not_committed"
                runtime["status"] = "blocked_not_committed"
                self.add_record(
                    "settlement", "SYSTEM", when,
                    f"《{treaty['title']}》未经双方共同承诺，合同不执行（门控拦截）",
                    treaty_id=tid, settlement_id=settlement_id,
                    status="blocked_not_committed", round_no=round_no,
                )
                continue

            legs = treaty["terms"]
            short = self._first_unfundable(legs)
            if short is not None:
                owner, asset, need, have = short
                tstate["status"] = "breached"
                runtime["status"] = "failed_shortage"
                breach_rec = self.add_record(
                    "breach", owner, when,
                    f"违约归入第 {round_no} 轮：{self.player_name(owner)} 无法交付 {self.asset_name(asset)}"
                    f"（需 {need}，仅有 {have}），《{treaty['title']}》整约失败、不转移任何资源",
                    treaty_id=tid, settlement_id=settlement_id, round_no=round_no,
                    breach_of=treaty["id"], reason="insufficient_stock",
                    shortfall={"asset": asset, "required": need, "available": have, "missing": need - have},
                    failed_contract_transferred=0,
                )
                self.breaches.append(breach_rec)
                runtime["breach_ids"].append(breach_rec["id"])
                continue

            tstate["status"] = "executed"
            for leg in legs:
                applied = self.ledger.transfer(leg["from"], leg["to"], leg["asset"], leg["qty"])
                rec = self.add_record(
                    "delivery", leg["from"], when,
                    f"{self.player_name(leg['from'])} 交付 {self.asset_name(leg['asset'])}×{leg['qty']} "
                    f"给 {self.player_name(leg['to'])}",
                    treaty_id=tid, settlement_id=settlement_id, leg_id=leg.get("id"),
                    asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                    qty=int(leg["qty"]), from_player=leg["from"], to_player=leg["to"],
                    status="delivered", round_no=round_no,
                )
                runtime["delivered"].append(
                    self._delivery_line(rec, leg, tid, settlement_id)
                )

        report = self._finalize_settlement_report(runtime)
        self.reports[settlement_id] = report
        return report

    def _settlement_order_index(self, sid: str) -> int:
        ordered = sorted(self.settlements_def.values(), key=lambda s: parse_time(s["cutoff_time"]))
        return next((i for i, s in enumerate(ordered) if s["id"] == sid), 10**9)

    def _first_unfundable(self, legs: list[dict], ledger: Ledger | None = None) -> tuple | None:
        led = ledger or self.ledger
        for leg in legs:
            have = led.balance(leg["from"], leg["asset"])
            if have < int(leg["qty"]):
                return leg["from"], leg["asset"], int(leg["qty"]), have
        return None

    def _delivery_line(self, rec: dict, leg: dict, treaty_id: str, settlement_id: str) -> dict:
        return {
            "record_id": rec["id"],
            "settlement_id": settlement_id,
            "treaty_id": treaty_id,
            "leg_id": leg.get("id"),
            "asset": leg["asset"],
            "asset_name": self.asset_name(leg["asset"]),
            "qty": int(leg["qty"]),
            "from_player": leg["from"],
            "from_player_name": self.player_name(leg["from"]),
            "to_player": leg["to"],
            "to_player_name": self.player_name(leg["to"]),
            "owner_player": leg["from"],
            "public_time": rec["public_time"],
        }

    def _finalize_settlement_report(self, runtime: dict) -> dict:
        return {
            "settlement_id": runtime["id"],
            "period": runtime.get("period"),
            "status": runtime["status"],
            "settle_time": runtime["settle_time"],
            "delivered": deepcopy(runtime["delivered"]),
            "reclaims": [r for r in self.reclaims if r.get("settlement_id") == runtime["id"]],
            "breach_ids": list(runtime["breach_ids"]),
            "terminated": runtime["status"] == "termination_settlement",
        }

    # ------------------------------------------------------------------ #
    # 第三方抵押物
    # ------------------------------------------------------------------ #

    def pledge_collateral(self, collateral_id: str, public_time: str) -> dict:
        col = self.collateral_def[collateral_id]
        self.ledger.transfer(col["owner"], col["account"], col["asset"], int(col["qty"]))
        self.collateral_state[collateral_id]["pledged"] = True
        rec = self.add_record(
            "pledge", col["owner"], public_time,
            f"第三方 {self.player_name(col['owner'])} 将抵押物 "
            f"{self.asset_name(col['asset'])}×{col['qty']} 入交易环托管（{col['account']}）",
            collateral_id=collateral_id, asset=col["asset"],
            qty=int(col["qty"]), escrow=col["account"], original_owner=col["owner"],
            conditional=True,
        )
        return rec

    def withdraw_collateral(self, collateral_id: str, public_time: str, settlement_id: str | None = None) -> dict:
        col = self.collateral_def[collateral_id]
        qty = int(col["qty"])
        if self.ledger.balance(col["account"], col["asset"]) < qty:
            raise TreatyError(
                f"抵押物 {collateral_id} 在托管账户余额不足，无法全额撤回"
            )
        self.ledger.transfer(col["account"], col["owner"], col["asset"], qty)
        self.collateral_state[collateral_id]["withdrawn"] = True
        rec = self.add_record(
            "withdraw_collateral", col["owner"], public_time,
            f"第三方 {self.player_name(col['owner'])} 撤回交易环中的抵押物："
            f"{self.asset_name(col['asset'])}×{qty} 由原主收回",
            collateral_id=collateral_id, asset=col["asset"], qty=qty,
            escrow=col["account"], original_owner=col["owner"],
        )
        reclaim = self.add_reclaim(
            public_time,
            {
                "asset": col["asset"],
                "qty": qty,
                "original_owner": col["owner"],
                "current_holder": col["owner"],
                "reason": "第三方撤回交易环抵押物，筹码/资产必须由原主收回",
                "related_record_id": rec["id"],
                "source": "collateral_withdrawal",
            },
        )
        if settlement_id:
            reclaim["settlement_id"] = settlement_id
        return rec

    # ------------------------------------------------------------------ #
    # 交易环：同时清算 / 拆约返还
    # ------------------------------------------------------------------ #

    def run_ring(
        self,
        ring_id: str,
        mode: str = "simultaneous",
        public_time: str | None = None,
        round_no: int = 1,
        bridge: bool = False,
    ) -> dict:
        ring_def = self.rings_def[ring_id]
        when = public_time or ring_def.get("run_time") or "1970-01-01T00:00:00+08:00"
        self.ring_run_count += 1
        run_id = f"RR-{self.ring_run_count:02d}"

        minring = find_minimal_ring(ring_def["contracts"])
        if minring is None:
            raise TreatyError(f"环 {ring_id} 未检测到依赖环")
        self.add_record(
            "ring_detected", "SYSTEM", when,
            f"识别交易环 {ring_id} 最小环：{' → '.join(minring['cycle'])}"
            f"（环长 {minring['length']}）",
            ring_id=ring_id, ring_run_id=run_id, cycle=minring["cycle"],
            ring_length=minring["length"], round_no=round_no,
        )

        if mode == "simultaneous":
            return self._ring_simultaneous(ring_def, minring, run_id, when, round_no)
        if mode == "split_return":
            return self._ring_split_return(ring_def, minring, run_id, when, round_no, bridge)
        raise TreatyError(f"未知清算模式：{mode}")

    def _ring_simultaneous(self, ring_def, minring, run_id, when, round_no) -> dict:
        legs = ring_legs(minring)
        inv_check = verify_minimal_ring_inventory(self.ledger, minring)

        try:
            self.ledger.assert_batch_feasible(legs)
            feasible = True
            shortage = None
        except Exception as exc:
            feasible = False
            shortage = self._classify_ring_shortage(minring, exc)

        report: dict[str, Any] = {
            "ring_run_id": run_id,
            "ring_id": ring_def["id"],
            "mode": "simultaneous",
            "cycle": minring["cycle"],
            "round": round_no,
            "public_time": when,
            "inventory_check": inv_check,
            "delivered": [],
            "reclaims": [],
            "rollbacks": [],
            "failed_contracts": [],
        }

        if not feasible:
            fc_id = shortage["contract_id"] if shortage else minring["cycle"][0]
            owner = shortage["owner"] if shortage else "SYSTEM"
            shortfall = shortage["shortfall"] if shortage else None
            self.add_record(
                "ring_failed", owner, when,
                f"多方同时清算拒绝环 {ring_def['id']}：{shortage and shortfall['asset']} "
                f"缺货，整环原子失败、零交割",
                ring_id=ring_def["id"], ring_run_id=run_id,
                failed_contract_id=fc_id, shortfall=shortfall,
                round_no=round_no,
            )
            if shortfall:
                breach_rec = self.add_record(
                    "breach", owner, when,
                    f"违约归入第 {round_no} 轮：{self.player_name(owner)} 在环 {ring_def['id']} "
                    f"中缺 {self.asset_name(shortfall['asset'])}"
                    f"（需 {shortfall['required']}，仅有 {shortfall['available']}）",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=fc_id, round_no=round_no,
                    breach_of=fc_id, reason="ring_shortage",
                    shortfall=shortfall, failed_contract_transferred=0,
                )
                self.breaches.append(breach_rec)
            report["status"] = "rejected_shortage"
            report["failed_contracts"] = [
                {
                    "contract_id": fc_id,
                    "owner_player": owner,
                    "shortfall": shortfall,
                    "transferred_qty": 0,
                    "transferred_legs": 0,
                    "rule": "失败合同不转移半份资源：整约原子失败，任何一条腿都不交割",
                }
            ]
            report["breach_ids"] = [b["id"] for b in self.breaches if b.get("ring_run_id") == run_id]
            self.reports[run_id] = report
            return report

        applied = self.ledger.apply_atomic_batch(legs)
        for leg, done in zip(legs, applied):
            rec = self.add_record(
                "delivery", leg["from"], when,
                f"[同时清算] {self.player_name(leg['from'])} 交割 "
                f"{self.asset_name(leg['asset'])}×{leg['qty']} → {self.player_name(leg['to'])}",
                ring_id=ring_def["id"], ring_run_id=run_id,
                contract_id=leg["contract_id"], leg_id=leg.get("id"),
                asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                qty=int(leg["qty"]), from_player=leg["from"], to_player=leg["to"],
                status="delivered", settlement_mode="simultaneous", round_no=round_no,
            )
            report["delivered"].append(
                self._ring_line(rec, leg, ring_def["id"], run_id)
            )
        report["status"] = "settled_simultaneous"
        report["breach_ids"] = []
        self.reports[run_id] = report
        return report

    def _classify_ring_shortage(self, minring: dict, exc: Exception) -> dict | None:
        msg = str(exc)
        if hasattr(exc, "owner") and hasattr(exc, "asset"):
            owner, asset = exc.owner, exc.asset
            required, have = exc.need, exc.have
        else:
            return None
        contract_id = None
        for contract in minring["contracts"]:
            for leg in contract.get("legs", []):
                if leg["from"] == owner and leg["asset"] == asset:
                    contract_id = contract["id"]
                    break
        return {
            "owner": owner,
            "contract_id": contract_id or minring["cycle"][0],
            "shortfall": {
                "asset": asset,
                "required": int(required),
                "available": int(have),
                "missing": int(getattr(exc, "missing", required - have)),
            },
        }

    def _ring_split_return(self, ring_def, minring, run_id, when, round_no, bridge: bool) -> dict:
        contracts_by_id = {c["id"]: c for c in ring_def["contracts"]}
        order = ring_def.get("split_order", minring["cycle"])
        bridge_col = self.collateral_def.get(ring_def.get("bridge_collateral")) if bridge else None
        escrow = bridge_col["account"] if bridge_col else None
        all_ring_legs = ring_legs(minring)

        report: dict[str, Any] = {
            "ring_run_id": run_id,
            "ring_id": ring_def["id"],
            "mode": "split_return",
            "cycle": minring["cycle"],
            "round": round_no,
            "public_time": when,
            "order": order,
            "bridge_enabled": bool(bridge_col),
            "delivered": [],
            "reclaims": [],
            "rollbacks": [],
            "failed_contracts": [],
            "breach_ids": [],
            "negative_steps": 0,
        }

        executed: list[dict] = []          # 已成功执行的合同运行信息
        bridge_draws: list[dict] = []      # 已发生的桥接出资
        bridge_funded_legs: set[tuple] = set()  # 由抵押桥接出资的合同腿

        for cid in order:
            contract = contracts_by_id[cid]
            legs = contract["legs"]

            # —— 原子性预演：在台账副本上规划桥接与全部腿 —— #
            probe = Ledger(self.ledger.snapshot())
            planned_bridges: list[dict] = []
            plan_ok = True
            failure = None
            for leg in legs:
                have = probe.balance(leg["from"], leg["asset"])
                need = int(leg["qty"])
                if have < need:
                    short = need - have
                    if bridge_col and probe.balance(escrow, leg["asset"]) >= short:
                        planned_bridges.append(
                            {"from": escrow, "to": leg["from"], "asset": leg["asset"], "qty": short}
                        )
                        bridge_funded_legs.add(
                            (cid, leg.get("id"), leg["from"], leg["to"], leg["asset"], need)
                        )
                        probe.transfer(escrow, leg["from"], leg["asset"], short)
                    else:
                        failure = {
                            "owner": leg["from"], "asset": leg["asset"],
                            "required": need, "available": have, "missing": short,
                        }
                        plan_ok = False
                        break
                try:
                    probe.transfer(leg["from"], leg["to"], leg["asset"], need)
                except Exception:
                    plan_ok = False
                    failure = {
                        "owner": leg["from"], "asset": leg["asset"],
                        "required": need, "available": probe.balance(leg["from"], leg["asset"]),
                        "missing": need - probe.balance(leg["from"], leg["asset"]),
                    }
                    break

            if not plan_ok:
                # 先判断整个环在净头寸意义上是否可行：
                # 可行但顺序走不动 = 依赖环导致的拆约死锁（非玩家违约）；
                # 不可行 = 一方真实缺货，失败合同整约零转移并记违约。
                global_feasible = True
                try:
                    self.ledger.assert_batch_feasible(all_ring_legs)
                except Exception:
                    global_feasible = False

                owner = failure["owner"]
                fc = {
                    "contract_id": cid,
                    "owner_player": owner,
                    "shortfall": failure,
                    "transferred_qty": 0,
                    "transferred_legs": 0,
                    "rule": "失败合同不转移半份资源：缺货腿导致整约原子失败",
                }
                report["failed_contracts"].append(fc)

                if global_feasible:
                    fc["kind"] = "cycle_deadlock"
                    self.add_record(
                        "deadlock", "SYSTEM", when,
                        f"拆约返还按顺序 {order} 履行到 {cid} 时无资源可启动："
                        f"依赖环 {minring['cycle']} 没有天然起点，严格逐笔台账会卡住；"
                        f"多方同时清算可整环原子解开。本合同零转移。",
                        ring_id=ring_def["id"], ring_run_id=run_id,
                        contract_id=cid, cycle=minring["cycle"], round_no=round_no,
                    )
                    self._rollback_ring_batch(
                        executed, bridge_draws, run_id, when, round_no, report, bridge_col,
                        bridge_funded_legs,
                    )
                    report["status"] = "deadlocked_cycle"
                    self.reports[run_id] = report
                    return report

                breach_rec = self.add_record(
                    "breach", owner, when,
                    f"违约归入第 {round_no} 轮：拆约履行到 {cid} 时 "
                    f"{self.player_name(owner)} 的 {self.asset_name(failure['asset'])} "
                    f"需 {failure['required']} 仅有 {failure['available']}，"
                    f"该合同零转移并触发拆约返还",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=cid, round_no=round_no, breach_of=cid,
                    reason="ring_shortage", shortfall=failure,
                    failed_contract_transferred=0,
                )
                self.breaches.append(breach_rec)
                report["breach_ids"].append(breach_rec["id"])
                self._rollback_ring_batch(
                    executed, bridge_draws, run_id, when, round_no, report, bridge_col,
                    bridge_funded_legs,
                )
                report["status"] = "rolled_back_after_failure"
                self.reports[run_id] = report
                return report

            # —— 预演通过：真实落账（桥接 + 合同全部腿） —— #
            contract_run = {"contract_id": cid, "leg_records": [], "bridge_records": []}
            for br in planned_bridges:
                self.ledger.transfer(br["from"], br["to"], br["asset"], br["qty"])
                brec = self.add_record(
                    "bridge_funding", bridge_col["owner"], when,
                    f"以第三方 {self.player_name(bridge_col['owner'])} 的抵押 "
                    f"{self.asset_name(br['asset'])}×{br['qty']} 桥接出资给 "
                    f"{self.player_name(br['to'])}（环内周转，须归还）",
                    ring_id=ring_def["id"], ring_run_id=run_id, contract_id=cid,
                    asset=br["asset"], qty=br["qty"], from_player=br["from"],
                    to_player=br["to"], original_owner=bridge_col["owner"],
                    conditional=True, round_no=round_no,
                )
                bridge_draws.append({**br, "record_id": brec["id"], "borrower": br["to"]})
                contract_run["bridge_records"].append(brec["id"])

            for leg in legs:
                self.ledger.transfer(leg["from"], leg["to"], leg["asset"], leg["qty"])
                rec = self.add_record(
                    "delivery", leg["from"], when,
                    f"[拆约履行·{cid}] {self.player_name(leg['from'])} 交割 "
                    f"{self.asset_name(leg['asset'])}×{leg['qty']} → {self.player_name(leg['to'])}",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=cid, leg_id=leg.get("id"),
                    asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                    qty=int(leg["qty"]), from_player=leg["from"], to_player=leg["to"],
                    status="delivered", settlement_mode="split_return", round_no=round_no,
                )
                line = self._ring_line(rec, leg, ring_def["id"], run_id)
                report["delivered"].append(line)
                contract_run["leg_records"].append(rec["id"])
            executed.append(contract_run)

        # —— 环全部履行：偿还桥接 —— #
        for draw in bridge_draws:
            if self.ledger.balance(draw["borrower"], draw["asset"]) >= draw["qty"]:
                self.ledger.transfer(draw["borrower"], escrow, draw["asset"], draw["qty"])
                self.add_record(
                    "bridge_repay", draw["borrower"], when,
                    f"环内回款到位，{self.player_name(draw['borrower'])} 偿还抵押桥接 "
                    f"{self.asset_name(draw['asset'])}×{draw['qty']} 回托管账户",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    asset=draw["asset"], qty=draw["qty"], from_player=draw["borrower"],
                    to_player=escrow, original_owner=bridge_col["owner"], round_no=round_no,
                )
            else:
                item = self.add_reclaim(
                    when,
                    {
                        "asset": draw["asset"], "qty": draw["qty"],
                        "original_owner": bridge_col["owner"],
                        "current_holder": draw["borrower"],
                        "reason": "桥接抵押未能偿还，必须原主收回",
                        "source": "bridge_outstanding",
                    },
                )
                report["reclaims"].append(item["id"])

        report["status"] = "settled_split_return"
        self.reports[run_id] = report
        return report

    def _rollback_ring_batch(
        self, executed, bridge_draws, run_id, when, round_no, report, bridge_col,
        bridge_funded_legs,
    ):
        """拆约返还：逆序冲销已执行合同的全部交割，并退回桥接筹码。"""
        for contract_run in reversed(executed):
            cid = contract_run["contract_id"]
            leg_rec_ids = contract_run["leg_records"]
            rec_by_id = {r["id"]: r for r in self.records}
            for rec_id in reversed(leg_rec_ids):
                rec = rec_by_id[rec_id]
                leg = {
                    "from": rec["from_player"], "to": rec["to_player"],
                    "asset": rec["asset"], "qty": rec["qty"],
                }
                self.ledger.reverse(leg)
                rev = self.add_record(
                    "reversal", rec["from_player"], when,
                    f"[拆约返还] 冲销 {cid} 的 {self.asset_name(rec['asset'])}×{rec['qty']} "
                    f"交割，资产原路退回 {self.player_name(rec['from_player'])}",
                    ring_run_id=run_id, contract_id=cid,
                    reverses_record_id=rec_id, asset=rec["asset"], qty=rec["qty"],
                    from_player=rec["to_player"], to_player=rec["from_player"],
                    status="reversed", round_no=round_no,
                )
                report["rollbacks"].append(
                    {"reversal_record_id": rev["id"], "reverses_record_id": rec_id,
                     "asset": rec["asset"], "qty": rec["qty"],
                     "return_to": rec["from_player"]}
                )
                # 桥接出资的腿，其资产原主是抵押提供方，返还行由桥接冲销统一登记，
                # 避免同一批筹码在结算栏里被重复计为两份“必须收回”。
                is_bridge_leg = any(
                    key[0] == cid and key[1] == rec.get("leg_id")
                    and key[4] == rec["asset"] and key[5] == rec["qty"]
                    for key in bridge_funded_legs
                )
                if not is_bridge_leg:
                    rcl = self.add_reclaim(
                        when,
                        {
                            "asset": rec["asset"], "qty": rec["qty"],
                            "original_owner": rec["from_player"],
                            "current_holder": rec["from_player"],
                            "reason": f"拆约返还：环内 {cid} 失败，已交割资产必须原主收回",
                            "related_record_id": rev["id"], "source": "split_rollback",
                        },
                    )
                    report["reclaims"].append(rcl["id"])

        for draw in reversed(bridge_draws):
            # 合同腿冲销后，桥接资产已沿链回到借款人，再退回托管账户
            if self.ledger.balance(draw["borrower"], draw["asset"]) >= draw["qty"]:
                self.ledger.transfer(draw["borrower"], draw["from"], draw["asset"], draw["qty"])
                owner_name = self.player_name(bridge_col["owner"]) if bridge_col else "系统"
                rev = self.add_record(
                    "reversal", bridge_col["owner"] if bridge_col else "SYSTEM", when,
                    f"[拆约返还] 桥接抵押 {self.asset_name(draw['asset'])}×{draw['qty']} "
                    f"退回托管账户，恢复第三方 {owner_name} 的抵押物",
                    ring_run_id=run_id, reverses_record_id=draw["record_id"],
                    asset=draw["asset"], qty=draw["qty"], bridge=True,
                    from_player=draw["borrower"], to_player=draw["from"],
                    status="reversed", round_no=round_no,
                )
                report["rollbacks"].append(
                    {"reversal_record_id": rev["id"], "reverses_record_id": draw["record_id"],
                     "asset": draw["asset"], "qty": draw["qty"],
                     "return_to": draw["from"]}
                )
                rcl = self.add_reclaim(
                    when,
                    {
                        "asset": draw["asset"], "qty": draw["qty"],
                        "original_owner": bridge_col["owner"],
                        "current_holder": draw["from"],
                        "reason": "拆约返还：桥接的第三方抵押筹码必须由原主收回",
                        "related_record_id": rev["id"], "source": "collateral_rollback",
                    },
                )
                report["reclaims"].append(rcl["id"])

    def _ring_line(self, rec: dict, leg: dict, ring_id: str, run_id: str) -> dict:
        return {
            "record_id": rec["id"],
            "ring_id": ring_id,
            "ring_run_id": run_id,
            "contract_id": leg.get("contract_id") or rec.get("contract_id"),
            "leg_id": leg.get("id"),
            "asset": leg["asset"],
            "asset_name": self.asset_name(leg["asset"]),
            "qty": int(leg["qty"]),
            "from_player": leg["from"],
            "from_player_name": self.player_name(leg["from"]),
            "to_player": leg["to"],
            "to_player_name": self.player_name(leg["to"]),
            "owner_player": leg["from"],
            "public_time": rec["public_time"],
        }

    # ------------------------------------------------------------------ #
    # 脚本驱动与结果/序列化
    # ------------------------------------------------------------------ #

    def run_script(self) -> "Session":
        for action in self.spec.get("script", []):
            kind = action["action"]
            if kind == "sign":
                self.sign(action["treaty"], action["player"], action["time"])
            elif kind == "terminate_notice":
                self.deliver_termination_notice(action["treaty"], action["by"], action["time"])
            elif kind == "settle":
                self.settle(action["settlement"], action.get("time"))
            elif kind == "pledge_collateral":
                self.pledge_collateral(action["collateral"], action["time"])
            elif kind == "withdraw_collateral":
                self.withdraw_collateral(action["collateral"], action["time"], action.get("settlement_id"))
            elif kind == "run_ring":
                self.run_ring(
                    action["ring"],
                    mode=action.get("mode", "simultaneous"),
                    public_time=action.get("time"),
                    round_no=action.get("round", 1),
                    bridge=action.get("bridge", False),
                )
            elif kind == "wait":
                continue
            else:
                raise TreatyError(f"未知脚本动作：{kind}")
        return self

    def result(self) -> dict:
        return {
            "key": self.spec.get("key"),
            "title": self.spec.get("title"),
            "input_hash": self.input_hash,
            "balances": self.ledger.balances,
            "records": self.records,
            "breaches": self.breaches,
            "notices": self.notices,
            "settlements": list(self.settlement_state.values()),
            "reports": list(self.reports.values()),
            "reclaims": self.reclaims,
            "treaty_state": self.treaty_state,
            "session_terminated_at": self.session_terminated_at,
            "seq": self.seq,
        }

    def to_save_envelope(self, saved_at: str) -> dict:
        return {
            "format": "negotreaty-save",
            "format_version": 1,
            "saved_at": saved_at,
            "scenario_key": self.spec.get("key"),
            "scenario_title": self.spec.get("title"),
            "input_hash": self.input_hash,
            "input_spec": self.spec,
            "state": {
                "balances": self.ledger.balances,
                "seq": self.seq,
                "records": self.records,
                "notices": self.notices,
                "treaty_state": self.treaty_state,
                "settlement_state": self.settlement_state,
                "collateral_state": self.collateral_state,
                "reclaims": self.reclaims,
                "reports": self.reports,
                "ring_run_count": self.ring_run_count,
                "session_terminated_at": self.session_terminated_at,
                "reclaim_seq": self._reclaim_seq,
            },
        }

    @classmethod
    def from_save_envelope(cls, envelope: dict) -> "Session":
        spec = envelope["input_spec"]
        session = cls(spec)
        state = envelope["state"]
        session.ledger = Ledger(state["balances"])
        session.seq = state["seq"]
        session.records = state["records"]
        session.notices = state.get("notices", [])
        session.treaty_state = state["treaty_state"]
        session.settlement_state = state.get("settlement_state", {})
        session.collateral_state = state.get("collateral_state", session.collateral_state)
        session.reclaims = state.get("reclaims", [])
        session.reports = state.get("reports", {})
        session.ring_run_count = state.get("ring_run_count", 0)
        session.session_terminated_at = state.get("session_terminated_at")
        session._reclaim_seq = state.get("reclaim_seq", len(session.reclaims))
        session.breaches = [r for r in session.records if r["kind"] == "breach"]
        return session


def treacy_clause_id(treaty: dict) -> str | None:
    clause = treaty.get("early_termination")
    return clause.get("clause_id") if clause else None


def run_spec(spec: dict) -> Session:
    return Session(spec).run_script()
