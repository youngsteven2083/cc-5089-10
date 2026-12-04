"""库存台账：严格划转、原子批次、回滚冲销与无负库存/守恒核对。"""

from __future__ import annotations

from copy import deepcopy

from .model import InsufficientStock


class Ledger:
    """以 {账户: {资产: 数量}} 表示的整数台账。

    账户既可以是玩家（A/B/C/D），也可以是托管账户（ESCROW_D、RING_POOL）。
    所有数量为非负整数；严格模式下 debit 前必须余额充足。
    """

    def __init__(self, initial: dict | None = None):
        self.balances: dict[str, dict[str, int]] = {}
        if initial:
            for owner, assets in initial.items():
                self.balances[owner] = {a: int(q) for a, q in assets.items()}

    def balance(self, owner: str, asset: str) -> int:
        return self.balances.get(owner, {}).get(asset, 0)

    def ensure_account(self, owner: str) -> dict[str, int]:
        return self.balances.setdefault(owner, {})

    def transfer(self, src: str, dst: str, asset: str, qty: int) -> dict:
        """执行一笔严格划转；不足时抛 InsufficientStock 且不产生任何变化。"""
        qty = int(qty)
        if qty <= 0:
            raise ValueError(f"划转数量必须为正整数：{asset} {qty}")
        have = self.balance(src, asset)
        if have < qty:
            raise InsufficientStock(src, asset, qty, have)
        self.ensure_account(src)[asset] = have - qty
        self.ensure_account(dst)[asset] = self.balance(dst, asset) + qty
        return {"from": src, "to": dst, "asset": asset, "qty": qty}

    def reverse(self, leg: dict) -> dict:
        """冲销一笔已完成划转（拆约返还）：把资产原路退回。"""
        return self.transfer(leg["to"], leg["from"], leg["asset"], leg["qty"])

    def snapshot(self) -> dict:
        return deepcopy(self.balances)

    def restore(self, snap: dict) -> None:
        self.balances = deepcopy(snap)

    def apply_atomic_batch(self, legs: list[dict]) -> list[dict]:
        """原子批次：先做整批可行性校验，再一次性过账。

        多方同时清算把整个交易环作为一个原子批次：批次边界保证
        任意账户/资产最终余额非负；批次内的循环流不做逐条余额检查
        （否则零起步的应收应付环会被误判为缺货）。
        """
        self.assert_batch_feasible(legs)
        applied = []
        for leg in legs:
            src, dst, asset, qty = leg["from"], leg["to"], leg["asset"], int(leg["qty"])
            self.ensure_account(src)[asset] = self.balance(src, asset) - qty
            self.ensure_account(dst)[asset] = self.balance(dst, asset) + qty
            applied.append({"from": src, "to": dst, "asset": asset, "qty": qty})
        return applied

    def assert_batch_feasible(self, legs: list[dict]) -> None:
        """按整批净头寸校验：初始 + 全部流入 >= 全部流出。"""
        projected: dict[str, dict[str, int]] = deepcopy(self.balances)
        for leg in legs:
            src, dst, asset, qty = leg["from"], leg["to"], leg["asset"], int(leg["qty"])
            projected.setdefault(src, {}).setdefault(asset, 0)
            projected.setdefault(dst, {}).setdefault(asset, 0)
            projected[src][asset] -= qty
            projected[dst][asset] += qty
        for owner, assets in projected.items():
            for asset, qty in assets.items():
                if qty < 0:
                    have = self.balance(owner, asset)
                    outgoing = sum(
                        int(l["qty"]) for l in legs if l["from"] == owner and l["asset"] == asset
                    )
                    incoming = sum(
                        int(l["qty"]) for l in legs if l["to"] == owner and l["asset"] == asset
                    )
                    raise InsufficientStock(owner, asset, outgoing, have + incoming)

    def replay_executable(self, legs: list[dict]) -> dict:
        """严格逐笔回放：每一步都要求来源余额充足。

        用贪心调度反复挑选当前可覆盖的腿执行；若仍有腿但没有一条可执行，
        判定为循环死锁（例如零起步的支付环未做净额/同时清算）。
        任何一笔失败都不会入账，因此台账全程不会出现负库存。
        """
        work = Ledger(self.snapshot())
        remaining = [dict(l) for l in legs]
        steps = []
        while remaining:
            ready_idx = next(
                (
                    i
                    for i, leg in enumerate(remaining)
                    if work.balance(leg["from"], leg["asset"]) >= int(leg["qty"])
                ),
                None,
            )
            if ready_idx is None:
                for leg in remaining:
                    steps.append(
                        {
                            "leg": leg,
                            "from_before": work.balance(leg["from"], leg["asset"]),
                            "from_after": work.balance(leg["from"], leg["asset"]),
                            "to_after": work.balance(leg["to"], leg["asset"]),
                            "non_negative": True,
                            "blocked": True,
                            "error": (
                                f"循环死锁：{leg['from']} 的 {leg['asset']} "
                                f"余额 {work.balance(leg['from'], leg['asset'])} "
                                f"< 需求 {leg['qty']}"
                            ),
                        }
                    )
                return {
                    "passed": False,
                    "deadlocked": True,
                    "negative_steps": 0,
                    "executed": len(legs) - len(remaining),
                    "steps": steps,
                    "final_balances": work.snapshot(),
                }
            leg = remaining.pop(ready_idx)
            before = work.balance(leg["from"], leg["asset"])
            work.transfer(leg["from"], leg["to"], leg["asset"], leg["qty"])
            steps.append(
                {
                    "leg": leg,
                    "from_before": before,
                    "from_after": work.balance(leg["from"], leg["asset"]),
                    "to_after": work.balance(leg["to"], leg["asset"]),
                    "non_negative": True,
                    "blocked": False,
                    "error": None,
                }
            )
        return {
            "passed": True,
            "deadlocked": False,
            "negative_steps": 0,
            "executed": len(legs),
            "steps": steps,
            "final_balances": work.snapshot(),
        }

    def all_non_negative(self, balances: dict | None = None) -> bool:
        balances = self.balances if balances is None else balances
        return all(q >= 0 for assets in balances.values() for q in assets.values())

    def conservation(self, before: dict, after: dict, asset: str | None = None) -> dict:
        """核对资产总量守恒（所有账户合计不变）。"""
        assets = {asset} if asset else {
            a for accts in {**before, **after}.values() for a in accts
        }
        result = {}
        for a in sorted(assets):
            total_before = sum(accts.get(a, 0) for accts in before.values())
            total_after = sum(accts.get(a, 0) for accts in after.values())
            result[a] = {"before": total_before, "after": total_after, "conserved": total_before == total_after}
        return result
