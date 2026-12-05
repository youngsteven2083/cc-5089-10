"""协商条约引擎：签署门控、回合结算、交易环清算、解约裁决与履约记录。

同一份语义在 web/engine.js 中有独立 JS 移植，供图形入口离线运行；
tests/js_parity.cjs 对两边的规范化结果做比对。
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from .ledger import Ledger
from .model import TreatyError, digest, parse_time
from .policy import POLICY_CONFIRM_NET, POLICY_STAGED_ESCROW, resolve_policy
from .ring import find_minimal_ring, net_position_legs, ring_legs, verify_minimal_ring_inventory


class Session:
    """一次协商条约局面的完整运行时。

    所有方法都修改本会话的台账与记录；run_spec(spec) 按 spec.script
    确定性地跑完一个规范局面。``policy`` 可传画像 id / 画像 dict / None
    （None 时取 ``spec.default_policy``，再缺省为 ``legacy``）。
    """

    def __init__(self, spec: dict, policy: str | dict | None = None):
        self.spec = spec
        self.input_hash = digest(spec)
        self.policy = resolve_policy(policy, spec)
        self.policy_id = self.policy["id"]
        players = spec.get("players", [])
        self.player_names = {p["id"]: p.get("name", p["id"]) for p in players}
        self.asset_names = {a["id"]: a.get("name", a["id"]) for a in spec.get("assets", [])}
        self.account_names = {
            a["id"]: a.get("name", a["id"]) for a in spec.get("accounts", [])
        }

        initial = deepcopy(spec.get("initial_inventory", {}))
        for acct in spec.get("accounts", []):
            initial.setdefault(acct["id"], {})
        self.ledger = Ledger(initial)

        self.treaties = {t["id"]: t for t in spec.get("treaties", [])}
        self.settlements_def = {s["id"]: s for s in spec.get("settlements", [])}
        self.rings_def = {r["id"]: r for r in spec.get("rings", [])}
        self.collateral_def = {c["id"]: c for c in spec.get("collateral", [])}

        self.treaty_state: dict[str, dict] = {
            tid: {
                "signatures": {}, "consents": {},
                "committed": False, "committed_at": None, "status": "draft",
            }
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
        self._credential_seq = 0
        # treaty_id -> {"escrow": account, "deposits": [{"record_id",asset,qty,depositor,leg_id}]}
        self.staged: dict[str, dict] = {}
        # settlement_id -> {"at", "notice_id", "treaty_ids"} 托管即时退场标记
        self.early_exits: dict[str, dict] = {}

    # ------------------------------------------------------------------ #
    # 记录
    # ------------------------------------------------------------------ #

    def player_name(self, pid: str) -> str:
        return self.player_names.get(pid) or self.account_names.get(pid) or pid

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
    # 延长同意与阶段可撤销托管（政策 P1/P2 分叉点）
    # ------------------------------------------------------------------ #

    def grant_extension(self, treaty_id: str, player: str, public_time: str) -> dict:
        """一方对延长条约作出同意；双方都同意后出具延长成立 commit。"""
        treaty = self.treaties.get(treaty_id)
        if treaty is None:
            raise TreatyError(f"未知条约：{treaty_id}")
        if player not in treaty["parties"]:
            raise TreatyError(f"玩家 {player} 不是条约 {treaty_id} 的当事方")
        state = self.treaty_state[treaty_id]
        consents = state.setdefault("consents", {})
        if player in consents:
            return next(
                r for r in self.records
                if r.get("kind") == "extension_consent"
                and r.get("treaty_id") == treaty_id
                and r.get("consent_player") == player
            )
        consents[player] = public_time
        rec = self.add_record(
            "extension_consent", player, public_time,
            f"{self.player_name(player)} 同意延长《{treaty['title']}》（延长确认）",
            treaty_id=treaty_id, consent_player=player,
            extension_of=treaty.get("extension_of"),
            policy_id=self.policy_id,
        )
        if set(consents) == set(treaty["parties"]):
            state["committed"] = True
            state["committed_at"] = max(consents.values())
            state["status"] = "committed"
            self.add_record(
                "commit", "SYSTEM", state["committed_at"],
                f"《{treaty['title']}》延长获双方同意，延长条约成立",
                treaty_id=treaty_id, phase="extension",
                extension_of=treaty.get("extension_of"),
                signers=[
                    {"player": p, "time": t, "kind": "extension_consent"}
                    for p, t in consents.items()
                ],
            )
        return rec

    def stage_deposit(self, treaty_id: str, public_time: str, player: str | None = None) -> list[dict]:
        """把条约腿（或指定一方的全部腿）缴存到条约托管账户。

        P1（一次确认再结算）下不移动任何资源，只留 ``stage_deferred``
        说明；P2 下逐腿做严格划转并登记可撤销 ``escrow_deposit``。
        """
        treaty = self.treaties.get(treaty_id)
        if treaty is None:
            raise TreatyError(f"未知条约：{treaty_id}")
        if not self.policy.get("staging"):
            rec = self.add_record(
                "stage_deferred", "SYSTEM", public_time,
                f"政策 {self.policy_id}（{self.policy['label']}）：不设阶段托管，"
                f"《{treaty['title']}》交换条件在结算生效前保留在各方手中",
                treaty_id=treaty_id, policy_id=self.policy_id, applied=False,
            )
            return [rec]

        escrow = f"ESCROW_{treaty_id}"
        self.account_names.setdefault(escrow, f"《{treaty['title']}》阶段托管账户")
        bucket = self.staged.setdefault(
            treaty_id, {"escrow": escrow, "deposits": []}
        )
        records: list[dict] = []
        for leg in treaty["terms"]:
            if player is not None and leg["from"] != player:
                continue
            self.ledger.transfer(leg["from"], escrow, leg["asset"], int(leg["qty"]))
            rec = self.add_record(
                "escrow_deposit", leg["from"], public_time,
                f"[阶段托管·可撤销] {self.player_name(leg['from'])} 将 "
                f"{self.asset_name(leg['asset'])}×{leg['qty']} 缴存至 {escrow}"
                f"（{treaty_id} 延长交换；若一方退场即原路退回）",
                treaty_id=treaty_id, escrow=escrow, leg_id=leg.get("id"),
                asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                qty=int(leg["qty"]), from_player=leg["from"], to_player=escrow,
                policy_id=self.policy_id, revocable=True, status="deposited",
            )
            bucket["deposits"].append({
                "record_id": rec["id"], "leg_id": leg.get("id"),
                "asset": leg["asset"], "qty": int(leg["qty"]),
                "depositor": leg["from"],
            })
            records.append(rec)
        return records

    # ------------------------------------------------------------------ #
    # 分级解约凭据与分方记录视图 / 规程判定
    # ------------------------------------------------------------------ #

    def _next_credential_id(self, suffix: str) -> str:
        self._credential_seq += 1
        return f"XCR-{self._credential_seq:03d}-{suffix}"

    def issue_exit_credentials(
        self,
        treaty: dict,
        notice: dict,
        effective_at: str,
        procedure: str,
        refund_lines: list[dict],
        round_no: int = 1,
    ) -> list[dict]:
        """出具一份双方可见的公共凭据 + 每个当事方一份私有回执。

        ``refund_lines`` 形如
        ``[{"asset","qty","owner","record_id"}]``，只写入对应方的私有回执。
        """
        treaty_id = treaty["id"]
        parties = list(treaty["parties"])
        exiter = notice["by"]
        creds: list[dict] = []

        pub_id = self._next_credential_id("PUB")
        pub_refunds = [
            {k: line[k] for k in ("asset", "asset_name", "qty", "owner", "record_id") if k in line}
            for line in refund_lines
        ]
        pub = self.add_record(
            "exit_credential", "SYSTEM", effective_at,
            f"解约凭据 {pub_id}（双方可见）：{self.player_name(exiter)} 就"
            f"《{treaty['title']}》退场，适用规程 {procedure}，生效时点 {effective_at[11:16]}",
            round_no=round_no,
            credential_id=pub_id, visibility="public", visible_to=parties,
            credential_scope="joint_exit_certificate",
            treaty_id=treaty_id, notice_id=notice["id"], exiter=exiter,
            effective_at=effective_at, effective_basis=procedure,
            resolved_settlement=notice.get("resolved_settlement"),
            procedure=procedure, refund_lines=pub_refunds,
            policy_id=self.policy_id,
        )
        creds.append(pub)

        for pid in parties:
            cid = self._next_credential_id(f"PRV-{pid}")
            own_lines = [line for line in refund_lines if line.get("owner") == pid]
            returned_desc = "、".join(
                f"{self.asset_name(line['asset'])}×{line['qty']}" for line in own_lines
            ) or "无（本规程在结算时点生效，生效前无缴存）"
            priv = self.add_record(
                "exit_credential", pid, effective_at,
                f"解约凭据 {cid}（仅 {self.player_name(pid)} 可见）："
                f"《{treaty['title']}》退场私有回执；本人实际退回 {returned_desc}；"
                f"规程 {procedure}，生效 {effective_at[11:16]}",
                round_no=round_no,
                credential_id=cid, visibility="private", visible_to=[pid],
                credential_scope="party_receipt",
                treaty_id=treaty_id, notice_id=notice["id"], exiter=exiter,
                effective_at=effective_at, effective_basis=procedure,
                resolved_settlement=notice.get("resolved_settlement"),
                procedure=procedure, own_refund_lines=deepcopy(own_lines),
                policy_id=self.policy_id,
            )
            creds.append(priv)
        return creds

    def party_record_view(self, player: str) -> dict:
        """离席后分别重开某一方的交易记录：返回该方可见记录与被锁定的凭据占位。"""
        party_treaties = {
            tid for tid, t in self.treaties.items() if player in t.get("parties", [])
        }
        party_sids = {
            s["id"] for s in self.settlements_def.values()
            if any(tid in party_treaties for tid in s.get("treaty_ids", []))
        }
        visible: list[dict] = []
        locked_credentials: list[dict] = []
        for rec in sorted(self.records, key=lambda r: r["seq"]):
            if rec["kind"] == "exit_credential":
                if player in rec.get("visible_to", []):
                    visible.append(rec)
                else:
                    locked_credentials.append({
                        "record_id": rec["id"],
                        "credential_id": rec.get("credential_id"),
                        "visibility": rec.get("visibility"),
                        "visible_to": rec.get("visible_to"),
                        "title": rec["title"],
                        "locked_for": player,
                    })
                continue
            relevant = (
                rec.get("owner_player") == player
                or rec.get("from_player") == player
                or rec.get("to_player") == player
                or rec.get("consent_player") == player
                or rec.get("treaty_id") in party_treaties
                or rec.get("settlement_id") in party_sids
            )
            if relevant:
                visible.append(rec)
        return {
            "player": player,
            "player_name": self.player_name(player),
            "records": visible,
            "locked_credentials": locked_credentials,
        }

    def classify_termination_procedure(self, player: str) -> dict:
        """仅依据该方可见文字与实际退还筹码，判定本次解约适用哪套规程。

        判定条件与 web/engine.js 的 ``classifyTerminationProcedure`` 逐行对应，
        也写入 output/policy_comparison.json 的 judgment_rules。
        """
        view = self.party_record_view(player)
        visible = view["records"]
        refund_lines: list[dict] = []
        for rec in visible:
            if rec["kind"] == "escrow_refund" and rec.get("to_player") == player:
                refund_lines.append({
                    "record_id": rec["id"], "asset": rec["asset"],
                    "asset_name": rec.get("asset_name") or self.asset_name(rec["asset"]),
                    "qty": int(rec["qty"]), "from_player": rec.get("from_player"),
                    "at": rec["public_time"],
                })
        escrow_cred = [
            r for r in visible
            if r["kind"] == "exit_credential"
            and r.get("procedure") == POLICY_STAGED_ESCROW
        ]
        adjacent_terms = [
            r for r in visible
            if r["kind"] == "termination"
            and r.get("effective_basis") == "adjacent_settlement_cutoff_rule"
        ]
        returned: dict[str, int] = {}
        for line in refund_lines:
            returned[line["asset"]] = returned.get(line["asset"], 0) + line["qty"]

        text_evidence = [
            {"record_id": r["id"], "kind": r["kind"], "title": r["title"],
             "credential_id": r.get("credential_id"), "visibility": r.get("visibility")}
            for r in visible
            if r["kind"] in ("escrow_refund", "exit_credential", "termination", "termination_notice")
        ]

        if refund_lines or escrow_cred:
            procedure = POLICY_STAGED_ESCROW
            conditions = [
                "可见记录中存在 escrow_refund 且接收方为本人（实际退还筹码）",
                "或可见 exit_credential.procedure=staged_escrow_refund（凭据文字自述规程）",
            ]
            if not refund_lines:
                conditions.append("注：凭据可见但本人名下无退款行（可能退款属于另一方）")
        elif adjacent_terms:
            procedure = POLICY_CONFIRM_NET
            conditions = [
                "可见 termination 记录的 effective_basis=adjacent_settlement_cutoff_rule",
                "可见记录中没有任何 escrow_refund 入账给本人（生效前无资源退回）",
            ]
        else:
            procedure = "unknown"
            conditions = ["该方可见流水中缺少解约生效/退回证据，无法判定规程"]

        return {
            "player": player,
            "player_name": self.player_name(player),
            "procedure": procedure,
            "rule": "visible_text_and_actual_returned_chips",
            "conditions": conditions,
            "text_evidence": text_evidence,
            "returned_lines": refund_lines,
            "returned_chips": returned,
            "balance_after": deepcopy(self.ledger.balances.get(player, {})),
            "locked_credentials": view["locked_credentials"],
        }

    def _apply_staged_exit(self, treaty: dict, notice: dict, when: str) -> dict:
        """P2：通知送达时点即时退回托管缴存、登记即时解约与分级凭据。"""
        treaty_id = treaty["id"]
        target = notice.get("resolved_settlement")
        sdef = self.settlements_def.get(target or "")
        round_no = sdef.get("round", 1) if sdef else 1
        bucket = self.staged.get(treaty_id)
        refund_lines: list[dict] = []

        if bucket:
            for dep in bucket["deposits"]:
                self.ledger.transfer(
                    bucket["escrow"], dep["depositor"], dep["asset"], dep["qty"]
                )
                rrec = self.add_record(
                    "escrow_refund", dep["depositor"], when,
                    f"[托管即时退回] {self.asset_name(dep['asset'])}×{dep['qty']} "
                    f"由托管账户 {bucket['escrow']} 原路退回 "
                    f"{self.player_name(dep['depositor'])}（{treaty_id} 反悔退场）",
                    treaty_id=treaty_id, escrow=bucket["escrow"],
                    asset=dep["asset"], asset_name=self.asset_name(dep["asset"]),
                    qty=int(dep["qty"]), from_player=bucket["escrow"],
                    to_player=dep["depositor"], original_owner=dep["depositor"],
                    reverses_record_id=dep["record_id"],
                    policy_id=self.policy_id, status="refunded",
                    round_no=round_no,
                )
                self.add_reclaim(when, {
                    "asset": dep["asset"], "qty": dep["qty"],
                    "original_owner": dep["depositor"],
                    "current_holder": dep["depositor"],
                    "reason": "阶段托管解约：可撤销缴存在退场时点原路退回，资源必须回到原主",
                    "related_record_id": rrec["id"],
                    "source": "staged_escrow_refund",
                })
                refund_lines.append({
                    "asset": dep["asset"],
                    "asset_name": self.asset_name(dep["asset"]),
                    "qty": int(dep["qty"]),
                    "owner": dep["depositor"],
                    "record_id": rrec["id"],
                })

        self.treaty_state[treaty_id]["status"] = "terminated"
        term = self.add_record(
            "termination", notice["by"], when,
            f"提前解约即时生效于送达时点 {when[11:16]}：《{treaty['title']}》按 "
            f"{self.policy_id} 规程退场，阶段托管资源已原路退回",
            treaty_id=treaty_id, settlement_id=target,
            affected_settlement=target, notice_id=notice["id"],
            clause_id=treacy_clause_id(treaty),
            transferred_qty=0, round_no=round_no,
            effective_at=when,
            effective_basis="escrow_refund_immediate",
            procedure=self.policy_id,
            refund_lines=deepcopy(refund_lines),
            policy_id=self.policy_id,
        )
        if target:
            self.session_terminated_at = target
            self.early_exits[target] = {
                "at": when, "notice_id": notice["id"], "treaty_ids": [treaty_id],
            }
        self.issue_exit_credentials(
            treaty, notice, when, self.policy_id, refund_lines, round_no
        )
        return term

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

    def deliver_termination_notice(
        self, treaty_id: str, by: str, public_time: str, reason: str | None = None
    ) -> dict:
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
            "reason": reason,
        }
        self.notices.append(notice)
        reason_text = f"（理由：{reason}）" if reason else ""
        notice_rec = self.add_record(
            "termination_notice", by, public_time,
            f"{self.player_name(by)} 就《{treaty['title']}》送达提前解约通知{reason_text}",
            treaty_id=treaty_id,
            notice_id=notice["id"],
            resolved_settlement=target,
            clause_id=clause.get("clause_id"),
            reason=reason,
            resolution=(
                f"按条款 {clause.get('clause_id', 'EC')}：该通知影响结算 {target}"
                if target
                else "通知晚于全部结算截止，无可影响的结算"
            ),
        )
        if self.policy.get("termination") == "escrow_refund_immediate":
            self._apply_staged_exit(treaty, notice, public_time)
        return notice_rec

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

        early = self.early_exits.get(settlement_id)
        if early:
            runtime["status"] = "skipped_early_refund_exit"
            runtime["early_exit_at"] = early["at"]
            self.add_record(
                "settlement", "SYSTEM", when,
                f"结算 {settlement_id} 跳过：{early['at'][11:16]} 反悔通知已按阶段托管退回规程"
                f"即时生效，已缴存资源原路退回，本结算不再履行待交换条件",
                settlement_id=settlement_id, status=runtime["status"],
                early_exit_at=early["at"], round_no=round_no,
            )
            for tid in runtime["treaty_ids"]:
                tstate = self.treaty_state[tid]
                tstate["status"] = "skipped_session_terminated"
                self.add_record(
                    "session_closed", "SYSTEM", when,
                    f"《{self.treaties[tid]['title']}》已于 {early['at'][11:16]} 即时退场，"
                    f"结算 {settlement_id} 关闭（零新增交割）",
                    treaty_id=tid, settlement_id=settlement_id, round_no=round_no,
                )
            report = self._finalize_settlement_report(runtime)
            self.reports[settlement_id] = report
            return report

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
                term_fields: dict[str, Any] = {}
                if self.policy.get("credentials"):
                    term_fields = {
                        "effective_at": when,
                        "effective_basis": "adjacent_settlement_cutoff_rule",
                        "procedure": self.policy_id,
                        "policy_id": self.policy_id,
                    }
                self.add_record(
                    "termination", notice["by"], when,
                    f"提前解约生效于 {settlement_id}（{when[11:16]}）：《{treaty['title']}》"
                    f"待履行交换条件取消，不发生交割",
                    treaty_id=tid, settlement_id=settlement_id,
                    affected_settlement=settlement_id, notice_id=notice["id"],
                    clause_id=treacy_clause_id(treaty),
                    transferred_qty=0, round_no=round_no,
                    **term_fields,
                )
                if self.policy.get("credentials"):
                    self.issue_exit_credentials(
                        treaty, notice, when, self.policy_id, [], round_no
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
            "early_exit_at": runtime.get("early_exit_at"),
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
        if mode == "net":
            return self._ring_net(ring_def, minring, run_id, when, round_no)
        if mode == "escrow":
            return self._ring_escrow(ring_def, minring, run_id, when, round_no)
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

    def _ring_net(self, ring_def, minring, run_id, when, round_no) -> dict:
        """同时净额交割：先按资产聚合净头寸，再只过净腿（3 条）。

        与 simultaneous 的差别：simultaneous 对 6 条毛腿做原子批次
        （环内循环流靠批次净头寸校验解开）；net 先把同一资产的循环流
        抵消为净差额，直接严格划转 3 条净腿，过账次数最少。
        """
        legs = ring_legs(minring)
        net_legs, net_summary = net_position_legs(legs)
        inv_check = verify_minimal_ring_inventory(self.ledger, minring)

        try:
            self.ledger.assert_batch_feasible(net_legs)
            feasible = True
            shortage = None
        except Exception as exc:
            feasible = False
            shortage = self._classify_ring_shortage(minring, exc)

        report: dict[str, Any] = {
            "ring_run_id": run_id,
            "ring_id": ring_def["id"],
            "mode": "net",
            "cycle": minring["cycle"],
            "round": round_no,
            "public_time": when,
            "inventory_check": inv_check,
            "netting": {"net_legs": net_legs, "by_asset": net_summary},
            "delivered": [],
            "deposits": [],
            "refunds": [],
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
                f"同时净额交割拒绝环 {ring_def['id']}：{shortfall and shortfall['asset']} "
                f"净头寸缺货（需 {shortfall and shortfall['required']}，仅有 "
                f"{shortfall and shortfall['available']}），整环原子失败、零交割",
                ring_id=ring_def["id"], ring_run_id=run_id,
                failed_contract_id=fc_id, shortfall=shortfall,
                mode="net", round_no=round_no,
            )
            if shortfall:
                breach_rec = self.add_record(
                    "breach", owner, when,
                    f"违约归入第 {round_no} 轮：净额清算环 {ring_def['id']} 中 "
                    f"{self.player_name(owner)} 缺 {self.asset_name(shortfall['asset'])}"
                    f"（需 {shortfall['required']}，仅有 {shortfall['available']}）",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=fc_id, round_no=round_no,
                    breach_of=fc_id, reason="ring_shortage",
                    shortfall=shortfall, failed_contract_transferred=0,
                )
                self.breaches.append(breach_rec)
            report["status"] = "rejected_shortage"
            report["failed_contracts"] = [self._zero_half_failure(fc_id, owner, shortfall, "net")]
            report["breach_ids"] = [b["id"] for b in self.breaches if b.get("ring_run_id") == run_id]
            self.reports[run_id] = report
            return report

        for leg in net_legs:
            self.ledger.transfer(leg["from"], leg["to"], leg["asset"], leg["qty"])
            rec = self.add_record(
                "delivery", leg["from"], when,
                f"[同时净额交割] {self.player_name(leg['from'])} 净交割 "
                f"{self.asset_name(leg['asset'])}×{leg['qty']} → {self.player_name(leg['to'])}"
                f"（毛环已净额抵消，归属 {leg.get('contract_id')}）",
                ring_id=ring_def["id"], ring_run_id=run_id,
                contract_id=leg.get("contract_id"), leg_id=leg.get("leg_id"),
                asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                qty=int(leg["qty"]), from_player=leg["from"], to_player=leg["to"],
                status="delivered", settlement_mode="net_settlement",
                netted=True, round_no=round_no,
            )
            report["delivered"].append(self._ring_line(rec, leg, ring_def["id"], run_id))
        report["status"] = "settled_net"
        report["breach_ids"] = []
        self.reports[run_id] = report
        return report

    def _ring_escrow(self, ring_def, minring, run_id, when, round_no) -> dict:
        """托管交割：净腿先逐笔缴存到环批次托管账户，全部缴存成功后再释放。

        释放前任一缴存因缺货失败：已缴存部分按缴存逆序原路退回，
        失败合同仍为零转移半份资源（释放一条腿都不发生）。
        """
        legs = ring_legs(minring)
        net_legs, net_summary = net_position_legs(legs)
        inv_check = verify_minimal_ring_inventory(self.ledger, minring)
        escrow_acct = f"ESCROW_RUN_{self.ring_run_count:02d}"
        self.account_names[escrow_acct] = f"环批次 {run_id} 托管账户"

        report: dict[str, Any] = {
            "ring_run_id": run_id,
            "ring_id": ring_def["id"],
            "mode": "escrow",
            "cycle": minring["cycle"],
            "round": round_no,
            "public_time": when,
            "inventory_check": inv_check,
            "escrow_account": escrow_acct,
            "netting": {"net_legs": net_legs, "by_asset": net_summary},
            "delivered": [],
            "deposits": [],
            "refunds": [],
            "reclaims": [],
            "rollbacks": [],
            "failed_contracts": [],
        }

        deposits: list[dict] = []
        failure_exc: Exception | None = None
        cycle_order = {cid: i for i, cid in enumerate(minring["cycle"])}
        deposit_order = sorted(
            net_legs,
            key=lambda l: (cycle_order.get(l.get("contract_id"), 99), l["asset"], l["from"]),
        )
        for leg in deposit_order:
            try:
                self.ledger.transfer(leg["from"], escrow_acct, leg["asset"], leg["qty"])
            except Exception as exc:  # InsufficientStock
                failure_exc = exc
                break
            rec = self.add_record(
                "escrow_deposit", leg["from"], when,
                f"[托管缴存] {self.player_name(leg['from'])} 将净额 "
                f"{self.asset_name(leg['asset'])}×{leg['qty']} 存入 {escrow_acct}"
                f"（环批次 {run_id}；释放前失败即原路退回）",
                ring_id=ring_def["id"], ring_run_id=run_id,
                contract_id=leg.get("contract_id"), leg_id=leg.get("leg_id"),
                asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                qty=int(leg["qty"]), from_player=leg["from"], to_player=escrow_acct,
                escrow=escrow_acct, policy_id="ring_escrow", revocable=True,
                status="deposited", round_no=round_no,
            )
            line = {
                "record_id": rec["id"], "contract_id": leg.get("contract_id"),
                "asset": leg["asset"], "asset_name": self.asset_name(leg["asset"]),
                "qty": int(leg["qty"]), "depositor": leg["from"],
                "escrow": escrow_acct,
            }
            report["deposits"].append(line)
            deposits.append({"leg": leg, "record_id": rec["id"]})

        if failure_exc is not None:
            shortage = self._classify_ring_shortage(minring, failure_exc)
            fc_id = shortage["contract_id"] if shortage else minring["cycle"][0]
            owner = shortage["owner"] if shortage else "SYSTEM"
            shortfall = shortage["shortfall"] if shortage else None

            for dep in reversed(deposits):
                leg = dep["leg"]
                self.ledger.transfer(escrow_acct, leg["from"], leg["asset"], leg["qty"])
                rrec = self.add_record(
                    "escrow_refund", leg["from"], when,
                    f"[托管退回] 环批次 {run_id} 释放前失败，"
                    f"{self.asset_name(leg['asset'])}×{leg['qty']} 从 {escrow_acct} "
                    f"原路退回 {self.player_name(leg['from'])}",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=leg.get("contract_id"),
                    asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                    qty=int(leg["qty"]), from_player=escrow_acct,
                    to_player=leg["from"], original_owner=leg["from"],
                    escrow=escrow_acct, reverses_record_id=dep["record_id"],
                    status="refunded", round_no=round_no,
                )
                rcl = self.add_reclaim(when, {
                    "asset": leg["asset"], "qty": leg["qty"],
                    "original_owner": leg["from"], "current_holder": leg["from"],
                    "reason": "托管环释放前失败：已缴存资源必须原主收回",
                    "related_record_id": rrec["id"], "source": "escrow_ring_refund",
                })
                report["refunds"].append({
                    "record_id": rrec["id"], "reverses_record_id": dep["record_id"],
                    "asset": leg["asset"], "qty": int(leg["qty"]),
                    "return_to": leg["from"], "reclaim_id": rcl["id"],
                })
                report["reclaims"].append(rcl["id"])

            self.add_record(
                "ring_failed", owner, when,
                f"托管交割环 {ring_def['id']} 在缴存阶段失败：{shortfall and shortfall['asset']} "
                f"缺货，释放未开始；已缴存 {len(deposits)} 笔全部原路退回，失败合同零转移",
                ring_id=ring_def["id"], ring_run_id=run_id,
                failed_contract_id=fc_id, shortfall=shortfall,
                mode="escrow", round_no=round_no,
            )
            if shortfall:
                breach_rec = self.add_record(
                    "breach", owner, when,
                    f"违约归入第 {round_no} 轮：托管环 {ring_def['id']} 中 "
                    f"{self.player_name(owner)} 缺 {self.asset_name(shortfall['asset'])}"
                    f"（需 {shortfall['required']}，仅有 {shortfall['available']}）",
                    ring_id=ring_def["id"], ring_run_id=run_id,
                    contract_id=fc_id, round_no=round_no,
                    breach_of=fc_id, reason="ring_shortage",
                    shortfall=shortfall, failed_contract_transferred=0,
                )
                self.breaches.append(breach_rec)
            report["status"] = "rejected_escrow_refunded"
            report["failed_contracts"] = [self._zero_half_failure(fc_id, owner, shortfall, "escrow")]
            report["breach_ids"] = [b["id"] for b in self.breaches if b.get("ring_run_id") == run_id]
            report["escrow_balance_after"] = deepcopy(self.ledger.balances.get(escrow_acct, {}))
            self.reports[run_id] = report
            return report

        for dep in deposits:
            leg = dep["leg"]
            release_leg = {**leg, "from": escrow_acct, "to": leg["to"]}
            self.ledger.transfer(escrow_acct, leg["to"], leg["asset"], leg["qty"])
            rec = self.add_record(
                "delivery", "SYSTEM", when,
                f"[托管交割·释放] {escrow_acct} 向 {self.player_name(leg['to'])} "
                f"释放 {self.asset_name(leg['asset'])}×{leg['qty']}"
                f"（缴存 {dep['record_id']} 对应净额腿）",
                ring_id=ring_def["id"], ring_run_id=run_id,
                contract_id=leg.get("contract_id"), leg_id=leg.get("leg_id"),
                asset=leg["asset"], asset_name=self.asset_name(leg["asset"]),
                qty=int(leg["qty"]), from_player=escrow_acct, to_player=leg["to"],
                status="delivered", settlement_mode="escrow_release",
                netted=True, round_no=round_no,
            )
            report["delivered"].append(self._ring_line(rec, release_leg, ring_def["id"], run_id))
        report["status"] = "settled_escrow"
        report["breach_ids"] = []
        report["escrow_balance_after"] = deepcopy(self.ledger.balances.get(escrow_acct, {}))
        self.reports[run_id] = report
        return report

    @staticmethod
    def _zero_half_failure(fc_id: str, owner: str, shortfall: dict | None, mode: str) -> dict:
        return {
            "contract_id": fc_id,
            "owner_player": owner,
            "shortfall": shortfall,
            "transferred_qty": 0,
            "transferred_legs": 0,
            "mode": mode,
            "rule": "失败合同不转移半份资源：整约/整批原子失败，任何一条腿都不交割；"
                    "托管模式下已缴存部分在释放前全额原路退回",
        }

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
            elif kind == "extension_consent":
                self.grant_extension(action["treaty"], action["player"], action["time"])
            elif kind == "stage_deposit":
                self.stage_deposit(
                    action["treaty"], action["time"], player=action.get("player")
                )
            elif kind == "terminate_notice":
                self.deliver_termination_notice(
                    action["treaty"], action["by"], action["time"],
                    reason=action.get("reason"),
                )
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
            "policy_id": self.policy_id,
            "policy": self.policy,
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
            "credentials": [
                r for r in self.records if r["kind"] == "exit_credential"
            ],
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
                "credential_seq": self._credential_seq,
                "staged": self.staged,
                "early_exits": self.early_exits,
                "account_names": self.account_names,
                "policy_id": self.policy_id,
            },
        }

    @classmethod
    def from_save_envelope(cls, envelope: dict) -> "Session":
        spec = envelope["input_spec"]
        state = envelope["state"]
        policy_id = state.get("policy_id")
        session = cls(spec, policy=policy_id) if policy_id else cls(spec)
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
        session._credential_seq = state.get(
            "credential_seq",
            len([r for r in session.records if r.get("kind") == "exit_credential"]),
        )
        session.staged = state.get("staged", {})
        session.early_exits = state.get("early_exits", {})
        if state.get("account_names"):
            session.account_names.update(state["account_names"])
        session.breaches = [r for r in session.records if r["kind"] == "breach"]
        return session


def treacy_clause_id(treaty: dict) -> str | None:
    clause = treaty.get("early_termination")
    return clause.get("clause_id") if clause else None


def run_spec(spec: dict, policy: str | dict | None = None) -> Session:
    return Session(spec, policy=policy).run_script()
