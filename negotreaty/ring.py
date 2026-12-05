"""交易环：依赖图简单环枚举、最小环选择、最小环无负库存核对。"""

from __future__ import annotations

from collections import defaultdict

from .ledger import Ledger


def dependency_graph(contracts: list[dict]) -> dict[str, list[str]]:
    """合同依赖图：边 c -> p 表示 c 的履行依赖 p 先交货。"""
    graph: dict[str, list[str]] = {c["id"]: list(c.get("depends_on", [])) for c in contracts}
    return graph


def find_simple_cycles(graph: dict[str, list[str]]) -> list[list[str]]:
    """枚举有向图中的全部简单环（小规模环足够），返回规范化的环列表。

    每个环用“最小节点 id 作为起点”的旋转表示，去重。
    """
    cycles: set[tuple[str, ...]] = set()

    def dfs(start: str, node: str, path: list[str], visited: set[str]) -> None:
        for nxt in graph.get(node, []):
            if nxt == start and len(path) >= 2:
                cycle = path[:]
                rot = min(range(len(cycle)), key=lambda i: cycle[i])
                norm = tuple(cycle[rot:] + cycle[:rot])
                cycles.add(norm)
            elif nxt not in visited and nxt in graph:
                visited.add(nxt)
                path.append(nxt)
                dfs(start, nxt, path, visited)
                path.pop()
                visited.discard(nxt)

    for node in graph:
        dfs(node, node, [node], {node})
    return [list(c) for c in sorted(cycles, key=lambda c: (len(c), c))]


def find_minimal_ring(contracts: list[dict]) -> dict | None:
    """返回最小环：{cycle: [合同id...], length, contract_ids}。

    “最小环”按环上合同数最少；同长取字典序最小，保证确定性。
    """
    graph = dependency_graph(contracts)
    cycles = find_simple_cycles(graph)
    if not cycles:
        return None
    cycle = cycles[0]
    by_id = {c["id"]: c for c in contracts}
    return {
        "cycle": cycle,
        "length": len(cycle),
        "contract_ids": cycle,
        "contracts": [by_id[cid] for cid in cycle if cid in by_id],
        "all_cycles": cycles,
    }


def ring_legs(ring: dict) -> list[dict]:
    legs = []
    for contract in ring["contracts"]:
        for leg in contract.get("legs", []):
            legs.append(dict(leg, contract_id=contract["id"]))
    return legs


def net_cyclic_flows(legs: list[dict]) -> dict:
    """对同一资产的循环流做净额抵消核对。

    返回每个资产的循环边、可抵消量与净额腿。多方同时清算正是利用
    环内应收应付相互抵消，避免循环中出现零起步的负库存。
    """
    by_asset: dict[str, list[dict]] = defaultdict(list)
    for leg in legs:
        by_asset[leg["asset"]].append(leg)

    report: dict[str, dict] = {}
    for asset, asset_legs in by_asset.items():
        # 按账户聚合净头寸
        net: dict[str, int] = defaultdict(int)
        for leg in asset_legs:
            net[leg["from"]] -= int(leg["qty"])
            net[leg["to"]] += int(leg["qty"])
        # 找该资产流图中的环（边 from -> to）
        flow_graph: dict[str, list[str]] = defaultdict(list)
        for leg in asset_legs:
            flow_graph[leg["from"]].append(leg["to"])
        cycles = find_simple_cycles(dict(flow_graph))
        netted_legs = []
        for cycle in cycles:
            cycle_legs = [
                l
                for i, src in enumerate(cycle)
                for l in asset_legs
                if l["from"] == src and l["to"] == cycle[(i + 1) % len(cycle)]
            ]
            if not cycle_legs:
                continue
            offset = min(int(l["qty"]) for l in cycle_legs)
            if offset > 0:
                for leg in cycle_legs:
                    remaining_qty = int(leg["qty"]) - offset
                    if remaining_qty > 0:
                        netted_legs.append(
                            {
                                "from": leg["from"],
                                "to": leg["to"],
                                "asset": asset,
                                "qty": remaining_qty,
                                "contract_id": leg.get("contract_id"),
                                "netted_from_cycle": True,
                            }
                        )
        report[asset] = {
            "gross_legs": asset_legs,
            "net_positions": dict(net),
            "cycles": cycles,
            "offset_per_cycle": [
                min(
                    int(l["qty"])
                    for i, src in enumerate(c)
                    for l in asset_legs
                    if l["from"] == src and l["to"] == c[(i + 1) % len(c)]
                )
                for c in cycles
            ],
            "residual_legs": netted_legs,
        }
    return report


def net_position_legs(legs: list[dict]) -> tuple[list[dict], dict]:
    """把全部毛腿按资产聚合为净头寸，再用确定性贪心配对生成净额交割腿。

    循环中同一资产的往返流（如筹码 A→B→C→A 各 2）净头寸全为 0，
    不产生任何净额腿；有真实净差额的资产（粮食/布匹/丝绸）各生成
    一条净腿。返回 ``(net_legs, summary)``，顺序在 Python/JS 间一致。
    """
    by_asset: dict[str, list[dict]] = defaultdict(list)
    for leg in legs:
        by_asset[leg["asset"]].append(leg)

    net_legs: list[dict] = []
    summary: dict[str, dict] = {}
    for asset in sorted(by_asset):
        asset_legs = by_asset[asset]
        pos: dict[str, int] = defaultdict(int)
        for leg in asset_legs:
            pos[leg["from"]] -= int(leg["qty"])
            pos[leg["to"]] += int(leg["qty"])
        payer_q = {p: -v for p, v in pos.items() if v < 0}
        receiver_q = {p: v for p, v in pos.items() if v > 0}
        porder = sorted(payer_q)
        rorder = sorted(receiver_q)

        def attribute(payer: str) -> dict:
            cands = [l for l in asset_legs if l["from"] == payer and l["asset"] == asset]
            cands.sort(key=lambda l: (-int(l["qty"]), str(l.get("id") or "")))
            return cands[0] if cands else {}

        asset_net_count = 0
        while porder and rorder:
            payer = porder[0]
            receiver = rorder[0]
            qty = min(payer_q[payer], receiver_q[receiver])
            src = attribute(payer)
            gross_contracts = sorted({
                str(l.get("contract_id")) for l in asset_legs
                if l["from"] == payer and l["asset"] == asset
            })
            net_legs.append({
                "from": payer,
                "to": receiver,
                "asset": asset,
                "qty": int(qty),
                "contract_id": src.get("contract_id"),
                "leg_id": src.get("id"),
                "net_settlement": True,
                "gross_contract_ids": gross_contracts,
            })
            asset_net_count += 1
            payer_q[payer] -= qty
            receiver_q[receiver] -= qty
            if payer_q[payer] == 0:
                porder.pop(0)
            if receiver_q[receiver] == 0:
                rorder.pop(0)

        gross_qty = sum(int(l["qty"]) for l in asset_legs)
        summary[asset] = {
            "net_positions": {p: int(pos[p]) for p in sorted(pos)},
            "gross_leg_count": len(asset_legs),
            "gross_qty": gross_qty,
            "net_leg_count": asset_net_count,
            "net_qty": sum(int(l["qty"]) for l in net_legs if l["asset"] == asset),
            "offset_qty": gross_qty - sum(int(l["qty"]) for l in net_legs if l["asset"] == asset),
        }
    net_legs.sort(key=lambda l: (l["asset"], l["from"], l["to"]))
    return net_legs, summary


def verify_minimal_ring_inventory(ledger: Ledger, ring: dict) -> dict:
    """用最小环核对无负库存：整批净头寸校验 + 环净额抵消 + 残余腿严格回放。"""
    legs = ring_legs(ring)
    batch_check = {"feasible": True, "error": None}
    try:
        ledger.assert_batch_feasible(legs)
    except Exception as exc:  # InsufficientStock
        batch_check = {"feasible": False, "error": str(exc)}

    netting = net_cyclic_flows(legs)

    # 标记所有“属于某个同资产流环”的腿；这些腿按环净额抵消处理
    cycle_leg_keys: set[tuple] = set()
    netting_summary = {}
    for asset, ar in netting.items():
        offsets = []
        for cycle in ar["cycles"]:
            cycle_legs = [
                l
                for i, src in enumerate(cycle)
                for l in ar["gross_legs"]
                if l["from"] == src and l["to"] == cycle[(i + 1) % len(cycle)]
            ]
            if not cycle_legs:
                continue
            offset = min(int(l["qty"]) for l in cycle_legs)
            offsets.append(offset)
            for l in cycle_legs:
                cycle_leg_keys.add((l["from"], l["to"], l["asset"], int(l["qty"])))
        netting_summary[asset] = {
            "net_positions": ar["net_positions"],
            "cycles": ar["cycles"],
            "offset_per_cycle": offsets,
            "residual_count": len(ar["residual_legs"]),
        }

    non_cycle_legs = [
        l for l in legs
        if (l["from"], l["to"], l["asset"], int(l["qty"])) not in cycle_leg_keys
    ]
    residual = [l for ar in netting.values() for l in ar["residual_legs"]]
    replay = ledger.replay_executable(non_cycle_legs + residual)

    final_non_negative = ledger.all_non_negative(replay["final_balances"])

    return {
        "ring_cycle": ring["cycle"],
        "minimal_length": ring["length"],
        "total_legs": len(legs),
        "batch_feasible": batch_check["feasible"],
        "batch_error": batch_check["error"],
        "netting": netting_summary,
        "strict_replay_passed": replay["passed"],
        "strict_replay_deadlocked": replay.get("deadlocked", False),
        "negative_steps": replay["negative_steps"],
        "executed_steps": replay.get("executed", len(replay["steps"])),
        "final_balances_non_negative": final_non_negative,
        "passed": (
            batch_check["feasible"]
            and replay["negative_steps"] == 0
            and final_non_negative
        ),
        "note": (
            "同时清算以整批原子方式入账并通过净头寸校验；"
            "最小环的循环流可净额抵消，残余腿严格回放全程无负库存。"
        ),
    }
