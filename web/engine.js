/* 协商条约引擎的 JavaScript 移植（与 negotreaty/engine.py 同语义）。
 * 同时服务于浏览器图形入口（经典脚本，挂 window.NegoEngine）与
 * Node 跨实现 parity 测试（module.exports）。
 * 仅使用标准内置能力（TextEncoder / SHA-256 自实现），无外部依赖。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.NegoEngine = api;
  if (typeof globalThis !== "undefined") globalThis.NegoEngine = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // -------------------------------------------------------------- //
  // 基础工具：确定性 JSON 与 SHA-256（与 Python hashlib 结果一致）
  // -------------------------------------------------------------- //

  function canonicalJson(value) {
    return JSON.stringify(sortKeys(value));
  }

  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
      return out;
    }
    return value;
  }

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256Hex(message) {
    const bytes = new TextEncoder().encode(String(message));
    const K = new Uint32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
      0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
      0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
      0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]);
    const H = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000));
    dv.setUint32(paddedLen - 4, bitLen >>> 0);
    const w = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return Array.from(H).map((x) => x.toString(16).padStart(8, "0")).join("");
  }

  function digest(value) { return "sha256:" + sha256Hex(canonicalJson(value)); }
  function parseTime(s) { return new Date(s); }
  function deepCopy(v) { return JSON.parse(JSON.stringify(v)); }

  class InsufficientStock extends Error {
    constructor(owner, asset, need, have) {
      super(`库存不足：${owner} 的 ${asset} 需要 ${need}，仅有 ${have}，缺 ${need - have}`);
      this.name = "InsufficientStock";
      this.owner = owner; this.asset = asset; this.need = need; this.have = have;
      this.missing = need - have;
    }
  }

  // -------------------------------------------------------------- //
  // 台账
  // -------------------------------------------------------------- //

  class Ledger {
    constructor(initial) {
      this.balances = {};
      if (initial) for (const [owner, assets] of Object.entries(initial)) {
        this.balances[owner] = {};
        for (const [a, q] of Object.entries(assets)) this.balances[owner][a] = parseInt(q, 10);
      }
    }
    balance(owner, asset) { return (this.balances[owner] && this.balances[owner][asset]) || 0; }
    ensureAccount(owner) { if (!this.balances[owner]) this.balances[owner] = {}; return this.balances[owner]; }
    transfer(src, dst, asset, qty) {
      qty = parseInt(qty, 10);
      if (qty <= 0) throw new Error(`划转数量必须为正整数：${asset} ${qty}`);
      const have = this.balance(src, asset);
      if (have < qty) throw new InsufficientStock(src, asset, qty, have);
      this.ensureAccount(src)[asset] = have - qty;
      this.ensureAccount(dst)[asset] = this.balance(dst, asset) + qty;
      return { from: src, to: dst, asset, qty };
    }
    reverse(leg) { return this.transfer(leg.to, leg.from, leg.asset, leg.qty); }
    snapshot() { return deepCopy(this.balances); }
    assertBatchFeasible(legs) {
      const projected = deepCopy(this.balances);
      for (const leg of legs) {
        const qty = parseInt(leg.qty, 10);
        projected[leg.from] = projected[leg.from] || {};
        projected[leg.to] = projected[leg.to] || {};
        projected[leg.from][leg.asset] = (projected[leg.from][leg.asset] || 0) - qty;
        projected[leg.to][leg.asset] = (projected[leg.to][leg.asset] || 0) + qty;
      }
      for (const [owner, assets] of Object.entries(projected)) {
        for (const [asset, qty] of Object.entries(assets)) {
          if (qty < 0) {
            const have = this.balance(owner, asset);
            const outgoing = legs.filter((l) => l.from === owner && l.asset === asset)
              .reduce((s, l) => s + parseInt(l.qty, 10), 0);
            const incoming = legs.filter((l) => l.to === owner && l.asset === asset)
              .reduce((s, l) => s + parseInt(l.qty, 10), 0);
            throw new InsufficientStock(owner, asset, outgoing, have + incoming);
          }
        }
      }
    }
    applyAtomicBatch(legs) {
      this.assertBatchFeasible(legs);
      const applied = [];
      for (const leg of legs) {
        const qty = parseInt(leg.qty, 10);
        this.ensureAccount(leg.from)[leg.asset] = this.balance(leg.from, leg.asset) - qty;
        this.ensureAccount(leg.to)[leg.asset] = this.balance(leg.to, leg.asset) + qty;
        applied.push({ from: leg.from, to: leg.to, asset: leg.asset, qty });
      }
      return applied;
    }
    replayExecutable(legs) {
      const work = new Ledger(this.snapshot());
      const remaining = legs.map((l) => ({ ...l }));
      const steps = [];
      while (remaining.length) {
        let idx = -1;
        for (let i = 0; i < remaining.length; i++) {
          if (work.balance(remaining[i].from, remaining[i].asset) >= parseInt(remaining[i].qty, 10)) { idx = i; break; }
        }
        if (idx === -1) {
          for (const leg of remaining) {
            steps.push({ leg, from_before: work.balance(leg.from, leg.asset),
              from_after: work.balance(leg.from, leg.asset), to_after: work.balance(leg.to, leg.asset),
              non_negative: true, blocked: true,
              error: `循环死锁：${leg.from} 的 ${leg.asset} 余额 ${work.balance(leg.from, leg.asset)} < 需求 ${leg.qty}` });
          }
          return { passed: false, deadlocked: true, negative_steps: 0, executed: legs.length - remaining.length, steps, final_balances: work.snapshot() };
        }
        const leg = remaining.splice(idx, 1)[0];
        const before = work.balance(leg.from, leg.asset);
        work.transfer(leg.from, leg.to, leg.asset, leg.qty);
        steps.push({ leg, from_before: before, from_after: work.balance(leg.from, leg.asset),
          to_after: work.balance(leg.to, leg.asset), non_negative: true, blocked: false, error: null });
      }
      return { passed: true, deadlocked: false, negative_steps: 0, executed: legs.length, steps, final_balances: work.snapshot() };
    }
    allNonNegative(balances) {
      const b = balances || this.balances;
      return Object.values(b).every((assets) => Object.values(assets).every((q) => q >= 0));
    }
  }

  // -------------------------------------------------------------- //
  // 环检测
  // -------------------------------------------------------------- //

  function dependencyGraph(contracts) {
    const g = {};
    for (const c of contracts) g[c.id] = [...(c.depends_on || [])];
    return g;
  }

  function findSimpleCycles(graph) {
    const cycles = new Set();
    function dfs(start, node, path, visited) {
      for (const nxt of graph[node] || []) {
        if (nxt === start && path.length >= 2) {
          const cycle = path.slice();
          let rot = 0;
          for (let i = 1; i < cycle.length; i++) if (cycle[i] < cycle[rot]) rot = i;
          const norm = cycle.slice(rot).concat(cycle.slice(0, rot));
          cycles.add(norm.join("\u0000"));
        } else if (!visited.has(nxt) && graph[nxt]) {
          visited.add(nxt); path.push(nxt);
          dfs(start, nxt, path, visited);
          path.pop(); visited.delete(nxt);
        }
      }
    }
    for (const node of Object.keys(graph)) dfs(node, node, [node], new Set([node]));
    return Array.from(cycles).map((s) => s.split("\u0000"))
      .sort((a, b) => (a.length - b.length) || a.join(",").localeCompare(b.join(",")));
  }

  function findMinimalRing(contracts) {
    const graph = dependencyGraph(contracts);
    const cycles = findSimpleCycles(graph);
    if (!cycles.length) return null;
    const cycle = cycles[0];
    const byId = Object.fromEntries(contracts.map((c) => [c.id, c]));
    return { cycle, length: cycle.length, contract_ids: cycle,
      contracts: cycle.map((id) => byId[id]).filter(Boolean), all_cycles: cycles };
  }

  function ringLegs(ring) {
    const legs = [];
    for (const contract of ring.contracts) {
      for (const leg of contract.legs) legs.push({ ...leg, contract_id: contract.id });
    }
    return legs;
  }

  function netCyclicFlows(legs) {
    const byAsset = {};
    for (const leg of legs) (byAsset[leg.asset] = byAsset[leg.asset] || []).push(leg);
    const report = {};
    for (const [asset, assetLegs] of Object.entries(byAsset)) {
      const net = {};
      for (const leg of assetLegs) {
        net[leg.from] = (net[leg.from] || 0) - parseInt(leg.qty, 10);
        net[leg.to] = (net[leg.to] || 0) + parseInt(leg.qty, 10);
      }
      const flowGraph = {};
      for (const leg of assetLegs) (flowGraph[leg.from] = flowGraph[leg.from] || []).push(leg.to);
      const cycles = findSimpleCycles(flowGraph);
      const nettedLegs = [];
      const offsets = [];
      for (const cycle of cycles) {
        const cycleLegs = [];
        for (let i = 0; i < cycle.length; i++) {
          const src = cycle[i], dst = cycle[(i + 1) % cycle.length];
          for (const l of assetLegs) if (l.from === src && l.to === dst) cycleLegs.push(l);
        }
        if (!cycleLegs.length) continue;
        const offset = Math.min(...cycleLegs.map((l) => parseInt(l.qty, 10)));
        offsets.push(offset);
        for (const leg of cycleLegs) {
          const remain = parseInt(leg.qty, 10) - offset;
          if (remain > 0) nettedLegs.push({ from: leg.from, to: leg.to, asset, qty: remain,
            contract_id: leg.contract_id, netted_from_cycle: true });
        }
      }
      report[asset] = { gross_legs: assetLegs, net_positions: net, cycles,
        offset_per_cycle: offsets, residual_legs: nettedLegs };
    }
    return report;
  }

  function verifyMinimalRingInventory(ledger, ring) {
    const legs = ringLegs(ring);
    let batchFeasible = true, batchError = null;
    try { ledger.assertBatchFeasible(legs); } catch (e) { batchFeasible = false; batchError = e.message; }
    const netting = netCyclicFlows(legs);
    const cycleLegKeys = new Set();
    const nettingSummary = {};
    for (const [asset, ar] of Object.entries(netting)) {
      const offsets = [];
      for (const cycle of ar.cycles) {
        const cycleLegs = [];
        for (let i = 0; i < cycle.length; i++) {
          const src = cycle[i], dst = cycle[(i + 1) % cycle.length];
          for (const l of ar.gross_legs) if (l.from === src && l.to === dst) cycleLegs.push(l);
        }
        if (!cycleLegs.length) continue;
        const offset = Math.min(...cycleLegs.map((l) => parseInt(l.qty, 10)));
        offsets.push(offset);
        for (const l of cycleLegs) cycleLegKeys.add([l.from, l.to, l.asset, parseInt(l.qty, 10)].join("|"));
      }
      nettingSummary[asset] = { net_positions: ar.net_positions, cycles: ar.cycles,
        offset_per_cycle: offsets, residual_count: ar.residual_legs.length };
    }
    const nonCycle = legs.filter((l) => !cycleLegKeys.has([l.from, l.to, l.asset, parseInt(l.qty, 10)].join("|")));
    const residual = Object.values(netting).flatMap((ar) => ar.residual_legs);
    const replay = ledger.replayExecutable(nonCycle.concat(residual));
    const finalOk = ledger.allNonNegative(replay.final_balances);
    return {
      ring_cycle: ring.cycle, minimal_length: ring.length, total_legs: legs.length,
      batch_feasible: batchFeasible, batch_error: batchError, netting: nettingSummary,
      strict_replay_passed: replay.passed, strict_replay_deadlocked: !!replay.deadlocked,
      negative_steps: replay.negative_steps, executed_steps: replay.executed,
      final_balances_non_negative: finalOk,
      passed: batchFeasible && replay.negative_steps === 0 && finalOk,
      note: "同时清算以整批原子方式入账并通过净头寸校验；最小环的循环流可净额抵消，残余腿严格回放全程无负库存。",
    };
  }

  // -------------------------------------------------------------- //
  // 规范场景（与 negotreaty/scenarios.py 逐字段对应）
  // -------------------------------------------------------------- //

  const EC_CLAUSE = {
    clause_id: "EC-2P-01",
    title: "双人局提前解约条款",
    text: "任一方可在本双人局中送达提前解约通知。通知影响第一个截止时间不早于送达时间的结算：在某轮结算截止前送达的，于该次结算按解约处理；错过截止的，效力顺延至下一条相邻生效期限的结算。已完成的结算交割不溯及、不回滚。",
    rule: "first_settlement_with_cutoff_at_or_after_notice",
  };

  function buildTwoPlayerSpec(timing) {
    timing = timing || "after";
    const noticeTime = timing === "after"
      ? "2026-12-04T09:35:00+08:00" : "2026-12-04T09:20:00+08:00";
    return {
      spec_version: "1.0",
      key: `two_player_${timing}`,
      title: "双人局·相邻期限条约与提前解约（" + (timing === "after" ? "截止后送达" : "截止前送达") + "）",
      description: "甲方乙方在虚拟桌面分别签署晨约 T1（期限 P1，结算 S1 截止 09:30）与相邻的午约 T2（期限 P2，结算 S2 截止 10:00）。"
        + `甲方于 ${noticeTime.slice(11, 16)} 送达提前解约通知，引擎按条款裁决受影响的结算。`,
      players: [
        { id: "A", name: "甲方·林砚" },
        { id: "B", name: "乙方·周珩" },
      ],
      assets: [
        { id: "cloth", name: "布匹", unit: "匹" },
        { id: "grain", name: "粮食", unit: "袋" },
        { id: "silk", name: "丝绸", unit: "匹" },
        { id: "chip", name: "筹码", unit: "枚" },
      ],
      initial_inventory: { A: { cloth: 2, silk: 1 }, B: { grain: 2, chip: 1 } },
      accounts: [],
      treaties: [
        { id: "T1", title: "晨约·布匹换粮食（生效期限 P1）", parties: ["A", "B"], period: "P1",
          terms: [
            { id: "T1-L1", from: "A", to: "B", asset: "cloth", qty: 2 },
            { id: "T1-L2", from: "B", to: "A", asset: "grain", qty: 2 },
          ], early_termination: deepCopy(EC_CLAUSE) },
        { id: "T2", title: "午约·丝绸换筹码（相邻生效期限 P2）", parties: ["A", "B"], period: "P2",
          terms: [
            { id: "T2-L1", from: "A", to: "B", asset: "silk", qty: 1 },
            { id: "T2-L2", from: "B", to: "A", asset: "chip", qty: 1 },
          ], early_termination: null },
      ],
      settlements: [
        { id: "S1", period: "P1", round: 1, cutoff_time: "2026-12-04T09:30:00+08:00",
          settle_time: "2026-12-04T09:40:00+08:00", treaty_ids: ["T1"] },
        { id: "S2", period: "P2", round: 2, cutoff_time: "2026-12-04T10:00:00+08:00",
          settle_time: "2026-12-04T10:10:00+08:00", treaty_ids: ["T2"] },
      ],
      script: [
        { action: "sign", treaty: "T1", player: "A", time: "2026-12-04T09:05:00+08:00" },
        { action: "sign", treaty: "T1", player: "B", time: "2026-12-04T09:06:00+08:00" },
        { action: "sign", treaty: "T2", player: "A", time: "2026-12-04T09:07:00+08:00" },
        { action: "sign", treaty: "T2", player: "B", time: "2026-12-04T09:08:00+08:00" },
        { action: "terminate_notice", treaty: "T1", by: "A", time: noticeTime },
        { action: "settle", settlement: "S1", time: "2026-12-04T09:40:00+08:00" },
        { action: "settle", settlement: "S2", time: "2026-12-04T10:10:00+08:00" },
      ],
    };
  }

  function ringDef() {
    return {
      id: "R1", name: "最小三环（资源依赖环）",
      split_order: ["RC1", "RC2", "RC3"], bridge_collateral: "COL1",
      contracts: [
        { id: "RC1", title: "环约一·甲↔乙（筹码/粮食）", parties: ["A", "B"], depends_on: ["RC3"],
          legs: [
            { id: "RC1-L1", from: "A", to: "B", asset: "chip", qty: 2 },
            { id: "RC1-L2", from: "B", to: "A", asset: "grain", qty: 2 },
          ] },
        { id: "RC2", title: "环约二·乙↔丙（筹码/布匹）", parties: ["B", "C"], depends_on: ["RC1"],
          legs: [
            { id: "RC2-L1", from: "B", to: "C", asset: "chip", qty: 2 },
            { id: "RC2-L2", from: "C", to: "B", asset: "cloth", qty: 2 },
          ] },
        { id: "RC3", title: "环约三·丙↔甲（筹码/丝绸）", parties: ["C", "A"], depends_on: ["RC2"],
          legs: [
            { id: "RC3-L1", from: "C", to: "A", asset: "chip", qty: 2 },
            { id: "RC3-L2", from: "A", to: "C", asset: "silk", qty: 2 },
          ] },
      ],
    };
  }

  function buildRingSpec(modeScenario) {
    const shortage = modeScenario.indexOf("ring_shortage") === 0;
    const spec = {
      spec_version: "1.0", key: modeScenario,
      title: {
        ring_simultaneous: "最小三环·多方同时清算（无负库存核对）",
        ring_split_collateral: "最小三环·拆约返还与第三方抵押物撤回",
        ring_split_deadlock: "最小三环·拆约顺序循环死锁对照",
        ring_shortage_sim: "环形交易一方缺货·同时清算原子失败",
        ring_shortage_split: "环形交易一方缺货·拆约返还与全额回滚",
      }[modeScenario],
      description: "依赖链 RC1←RC3←RC2←RC1 构成最小三环；筹码流本身也是 3 环。",
      players: [
        { id: "A", name: "甲方·林砚" }, { id: "B", name: "乙方·周珩" },
        { id: "C", name: "丙方·陈渡" }, { id: "D", name: "丁方·苏离（第三方）" },
      ],
      assets: [
        { id: "silk", name: "丝绸", unit: "匹" },
        { id: "grain", name: "粮食", unit: "袋" },
        { id: "cloth", name: "布匹", unit: "匹" },
        { id: "chip", name: "筹码", unit: "枚" },
      ],
      initial_inventory: {
        A: { silk: 2 }, B: { grain: 2 },
        C: { cloth: shortage ? 1 : 2 }, D: { chip: 2 },
      },
      accounts: [{ id: "ESCROW_D", name: "丁方抵押托管账户" }],
      treaties: [], settlements: [], rings: [ringDef()],
      collateral: [{ id: "COL1", name: "丁方质押筹码（交易环抵押物）", asset: "chip", qty: 2,
        owner: "D", account: "ESCROW_D", ring_id: "R1" }],
      script: [
        { action: "pledge_collateral", collateral: "COL1", time: "2026-12-04T11:00:00+08:00" },
      ],
    };
    if (modeScenario === "ring_simultaneous") {
      spec.script.push({ action: "run_ring", ring: "R1", mode: "simultaneous", time: "2026-12-04T11:05:00+08:00", round: 1 });
    } else if (modeScenario === "ring_split_collateral") {
      spec.script.push({ action: "run_ring", ring: "R1", mode: "split_return", bridge: true, time: "2026-12-04T11:05:00+08:00", round: 1 });
      spec.script.push({ action: "withdraw_collateral", collateral: "COL1", time: "2026-12-04T11:10:00+08:00" });
    } else if (modeScenario === "ring_split_deadlock") {
      spec.script.push({ action: "run_ring", ring: "R1", mode: "split_return", bridge: false, time: "2026-12-04T11:05:00+08:00", round: 1 });
    } else if (modeScenario === "ring_shortage_sim") {
      spec.script.push({ action: "run_ring", ring: "R1", mode: "simultaneous", time: "2026-12-04T11:05:00+08:00", round: 1 });
    } else if (modeScenario === "ring_shortage_split") {
      spec.script.push({ action: "run_ring", ring: "R1", mode: "split_return", bridge: true, time: "2026-12-04T11:05:00+08:00", round: 1 });
    } else throw new Error(`未知环场景：${modeScenario}`);
    return spec;
  }

  function buildCanonicalSpecs() {
    return {
      two_player_after: buildTwoPlayerSpec("after"),
      two_player_before: buildTwoPlayerSpec("before"),
      ring_simultaneous: buildRingSpec("ring_simultaneous"),
      ring_split_collateral: buildRingSpec("ring_split_collateral"),
      ring_split_deadlock: buildRingSpec("ring_split_deadlock"),
      ring_shortage_sim: buildRingSpec("ring_shortage_sim"),
      ring_shortage_split: buildRingSpec("ring_shortage_split"),
    };
  }

  // -------------------------------------------------------------- //
  // 会话引擎（与 Python Session 对齐）
  // -------------------------------------------------------------- //

  class Session {
    constructor(spec) {
      this.spec = spec;
      this.input_hash = digest(spec);
      this.playerNames = Object.fromEntries((spec.players || []).map((p) => [p.id, p.name || p.id]));
      this.assetNames = Object.fromEntries((spec.assets || []).map((a) => [a.id, a.name || a.id]));
      const initial = deepCopy(spec.initial_inventory || {});
      for (const acct of spec.accounts || []) initial[acct.id] = initial[acct.id] || {};
      this.ledger = new Ledger(initial);
      this.treaties = Object.fromEntries((spec.treaties || []).map((t) => [t.id, t]));
      this.settlementsDef = Object.fromEntries((spec.settlements || []).map((s) => [s.id, s]));
      this.ringsDef = Object.fromEntries((spec.rings || []).map((r) => [r.id, r]));
      this.collateralDef = Object.fromEntries((spec.collateral || []).map((c) => [c.id, c]));
      this.treatyState = {};
      for (const tid of Object.keys(this.treaties)) {
        this.treatyState[tid] = { signatures: {}, committed: false, committed_at: null, status: "draft" };
      }
      this.settlementState = {};
      this.collateralState = {};
      for (const cid of Object.keys(this.collateralDef)) this.collateralState[cid] = { pledged: false, withdrawn: false };
      this.notices = [];
      this.records = [];
      this.breaches = [];
      this.reclaims = [];
      this.reports = {};
      this.ringRunCount = 0;
      this.seq = 0;
      this.sessionTerminatedAt = null;
      this._reclaimSeq = 0;
    }

    playerName(pid) { return this.playerNames[pid] || pid; }
    assetName(aid) { return this.assetNames[aid] || aid; }

    addRecord(kind, ownerPlayer, publicTime, title, roundNo, fields) {
      roundNo = roundNo == null ? 1 : roundNo;
      fields = fields || {};
      this.seq += 1;
      const rec = {
        id: `REC-${String(this.seq).padStart(4, "0")}`,
        seq: this.seq, kind, round: roundNo,
        owner_player: ownerPlayer,
        owner_name: this.playerNames[ownerPlayer] ? this.playerName(ownerPlayer) : "系统",
        public_time: publicTime, title, input_hash: this.input_hash,
      };
      for (const [k, v] of Object.entries(fields)) if (v != null) rec[k] = v;
      rec.record_digest = digest(Object.fromEntries(Object.entries(rec).filter(([k]) => k !== "record_digest")));
      this.records.push(rec);
      return rec;
    }

    addReclaim(publicTime, line) {
      this._reclaimSeq += 1;
      const item = {
        id: `RCL-${String(this._reclaimSeq).padStart(3, "0")}`,
        public_time: publicTime, asset: line.asset, asset_name: this.assetName(line.asset),
        qty: parseInt(line.qty, 10), original_owner: line.original_owner,
        original_owner_name: this.playerName(line.original_owner),
        current_holder: line.current_holder, reason: line.reason,
        related_record_id: line.related_record_id || null,
        source: line.source || "settlement",
      };
      this.reclaims.push(item);
      return item;
    }

    sign(treatyId, player, publicTime) {
      const treaty = this.treaties[treatyId];
      if (!treaty) throw new Error(`未知条约：${treatyId}`);
      if (!treaty.parties.includes(player)) throw new Error(`玩家 ${player} 不是条约 ${treatyId} 的当事方`);
      const state = this.treatyState[treatyId];
      if (state.signatures[player]) {
        return this.records.find((r) => r.kind === "sign" && r.treaty_id === treatyId && r.signature_player === player);
      }
      state.signatures[player] = publicTime;
      const rec = this.addRecord("sign", player, publicTime,
        `${this.playerName(player)} 签署《${treaty.title}》交换条件`, 1,
        { treaty_id: treatyId, signature_player: player });
      if (treaty.parties.every((p) => state.signatures[p])) {
        state.committed = true;
        state.committed_at = Object.values(state.signatures).sort().slice(-1)[0];
        state.status = "committed";
        this.addRecord("commit", "SYSTEM", state.committed_at,
          `《${treaty.title}》获双方共同承诺，合同成立并进入可履行状态`, 1,
          { treaty_id: treatyId, signers: Object.entries(state.signatures).map(([p, t]) => ({ player: p, time: t })) });
      }
      return rec;
    }

    resolveTerminationTarget(noticeTime) {
      const t = parseTime(noticeTime).getTime();
      const candidates = Object.values(this.settlementsDef)
        .sort((a, b) => parseTime(a.cutoff_time).getTime() - parseTime(b.cutoff_time).getTime());
      for (const s of candidates) if (parseTime(s.cutoff_time).getTime() >= t) return s.id;
      return null;
    }

    deliverTerminationNotice(treatyId, by, publicTime) {
      const treaty = this.treaties[treatyId];
      if (!treaty) throw new Error(`未知条约：${treatyId}`);
      const clause = treaty.early_termination || {};
      const target = this.resolveTerminationTarget(publicTime);
      const notice = {
        id: `NTC-${String(this.notices.length + 1).padStart(3, "0")}`,
        treaty_id: treatyId, by, time: publicTime, resolved_settlement: target,
        rule: clause.rule || "first_settlement_with_cutoff_at_or_after_notice",
      };
      this.notices.push(notice);
      return this.addRecord("termination_notice", by, publicTime,
        `${this.playerName(by)} 就《${treaty.title}》送达提前解约通知`, 1,
        { treaty_id: treatyId, notice_id: notice.id, resolved_settlement: target,
          clause_id: clause.clause_id || null,
          resolution: target ? `按条款 ${clause.clause_id || "EC"}：该通知影响结算 ${target}`
            : "通知晚于全部结算截止，无可影响的结算" });
    }

    settlementOrderIndex(sid) {
      const ordered = Object.values(this.settlementsDef)
        .sort((a, b) => parseTime(a.cutoff_time).getTime() - parseTime(b.cutoff_time).getTime());
      const i = ordered.findIndex((s) => s.id === sid);
      return i === -1 ? 1e9 : i;
    }

    firstUnfundable(legs, ledger) {
      const led = ledger || this.ledger;
      for (const leg of legs) {
        const have = led.balance(leg.from, leg.asset);
        if (have < parseInt(leg.qty, 10)) return [leg.from, leg.asset, parseInt(leg.qty, 10), have];
      }
      return null;
    }

    deliveryLine(rec, leg, treatyId, settlementId) {
      return {
        record_id: rec.id, settlement_id: settlementId, treaty_id: treatyId, leg_id: leg.id || null,
        asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
        from_player: leg.from, from_player_name: this.playerName(leg.from),
        to_player: leg.to, to_player_name: this.playerName(leg.to),
        owner_player: leg.from, public_time: rec.public_time,
      };
    }

    finalizeSettlementReport(rt) {
      return {
        settlement_id: rt.id, period: rt.period || null, status: rt.status, settle_time: rt.settle_time,
        delivered: deepCopy(rt.delivered),
        reclaims: this.reclaims.filter((r) => r.settlement_id === rt.id).map((r) => r.id),
        breach_ids: [...rt.breach_ids],
        terminated: rt.status === "termination_settlement",
      };
    }

    settle(settlementId, publicTime) {
      const sdef = this.settlementsDef[settlementId];
      if (!sdef) throw new Error(`未知结算：${settlementId}`);
      const when = publicTime || sdef.settle_time || sdef.cutoff_time;
      const roundNo = sdef.round || 1;
      const rt = { id: settlementId, period: sdef.period || null, cutoff_time: sdef.cutoff_time,
        settle_time: when, status: "pending", treaty_ids: [...(sdef.treaty_ids || [])],
        delivered: [], reclaims: [], breach_ids: [] };
      this.settlementState[settlementId] = rt;

      const targeting = this.notices.filter((n) => n.resolved_settlement === settlementId);

      if (this.sessionTerminatedAt &&
          this.settlementOrderIndex(this.sessionTerminatedAt) < this.settlementOrderIndex(settlementId)) {
        rt.status = "skipped_session_terminated";
        this.addRecord("settlement", "SYSTEM", when,
          `结算 ${settlementId} 跳过：提前解约已在前序结算 ${this.sessionTerminatedAt} 生效，本回合会话关闭`,
          roundNo, { settlement_id: settlementId, status: rt.status });
        for (const tid of rt.treaty_ids) {
          this.treatyState[tid].status = "skipped_session_terminated";
          this.addRecord("session_closed", "SYSTEM", when,
            `《${this.treaties[tid].title}》随会话关闭不再履行（零交割）`, roundNo,
            { treaty_id: tid, settlement_id: settlementId });
        }
        const report = this.finalizeSettlementReport(rt);
        this.reports[settlementId] = report;
        return report;
      }

      if (targeting.length) {
        const notice = targeting.slice().sort((a, b) => parseTime(a.time).getTime() - parseTime(b.time).getTime())[0];
        this.sessionTerminatedAt = settlementId;
        rt.status = "termination_settlement";
        this.addRecord("settlement", "SYSTEM", when,
          `结算 ${settlementId} 按提前解约条款处理：解约在本次结算生效`, roundNo,
          { settlement_id: settlementId, status: rt.status, notice_id: notice.id });
        for (const tid of rt.treaty_ids) {
          const treaty = this.treaties[tid];
          this.treatyState[tid].status = "terminated";
          const clause = treaty.early_termination || {};
          this.addRecord("termination", notice.by, when,
            `提前解约生效于 ${settlementId}：《${treaty.title}》待履行交换条件取消，不发生交割`,
            roundNo, { treaty_id: tid, settlement_id: settlementId, affected_settlement: settlementId,
              notice_id: notice.id, clause_id: clause.clause_id || null, transferred_qty: 0 });
        }
        const report = this.finalizeSettlementReport(rt);
        this.reports[settlementId] = report;
        return report;
      }

      rt.status = "executed";
      this.addRecord("settlement", "SYSTEM", when,
        `结算 ${settlementId} 开始：按已共同承诺的交换条件履行`, roundNo,
        { settlement_id: settlementId, status: "settling" });

      for (const tid of rt.treaty_ids) {
        const treaty = this.treaties[tid];
        const tstate = this.treatyState[tid];
        if (!tstate.committed) {
          tstate.status = "blocked_not_committed";
          rt.status = "blocked_not_committed";
          this.addRecord("settlement", "SYSTEM", when,
            `《${treaty.title}》未经双方共同承诺，合同不执行（门控拦截）`, roundNo,
            { treaty_id: tid, settlement_id: settlementId, status: "blocked_not_committed" });
          continue;
        }
        const legs = treaty.terms;
        const short = this.firstUnfundable(legs);
        if (short) {
          const [owner, asset, need, have] = short;
          tstate.status = "breached";
          rt.status = "failed_shortage";
          const breachRec = this.addRecord("breach", owner, when,
            `违约归入第 ${roundNo} 轮：${this.playerName(owner)} 无法交付 ${this.assetName(asset)}`
            + `（需 ${need}，仅有 ${have}），《${treaty.title}》整约失败、不转移任何资源`,
            roundNo, { treaty_id: tid, settlement_id: settlementId, breach_of: treaty.id,
              reason: "insufficient_stock",
              shortfall: { asset, required: need, available: have, missing: need - have },
              failed_contract_transferred: 0 });
          this.breaches.push(breachRec);
          rt.breach_ids.push(breachRec.id);
          continue;
        }
        tstate.status = "executed";
        for (const leg of legs) {
          this.ledger.transfer(leg.from, leg.to, leg.asset, leg.qty);
          const rec = this.addRecord("delivery", leg.from, when,
            `${this.playerName(leg.from)} 交付 ${this.assetName(leg.asset)}×${leg.qty} 给 ${this.playerName(leg.to)}`,
            roundNo, { treaty_id: tid, settlement_id: settlementId, leg_id: leg.id || null,
              asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
              from_player: leg.from, to_player: leg.to, status: "delivered" });
          rt.delivered.push(this.deliveryLine(rec, leg, tid, settlementId));
        }
      }
      const report = this.finalizeSettlementReport(rt);
      this.reports[settlementId] = report;
      return report;
    }

    pledgeCollateral(collateralId, publicTime) {
      const col = this.collateralDef[collateralId];
      this.ledger.transfer(col.owner, col.account, col.asset, col.qty);
      this.collateralState[collateralId].pledged = true;
      return this.addRecord("pledge", col.owner, publicTime,
        `第三方 ${this.playerName(col.owner)} 将抵押物 ${this.assetName(col.asset)}×${col.qty} 入交易环托管（${col.account}）`,
        1, { collateral_id: collateralId, asset: col.asset, qty: parseInt(col.qty, 10),
          escrow: col.account, original_owner: col.owner, conditional: true });
    }

    withdrawCollateral(collateralId, publicTime, settlementId) {
      const col = this.collateralDef[collateralId];
      const qty = parseInt(col.qty, 10);
      if (this.ledger.balance(col.account, col.asset) < qty) throw new Error(`抵押物 ${collateralId} 在托管账户余额不足`);
      this.ledger.transfer(col.account, col.owner, col.asset, qty);
      this.collateralState[collateralId].withdrawn = true;
      const rec = this.addRecord("withdraw_collateral", col.owner, publicTime,
        `第三方 ${this.playerName(col.owner)} 撤回交易环中的抵押物：${this.assetName(col.asset)}×${qty} 由原主收回`,
        1, { collateral_id: collateralId, asset: col.asset, qty, escrow: col.account, original_owner: col.owner });
      const reclaim = this.addReclaim(publicTime, {
        asset: col.asset, qty, original_owner: col.owner, current_holder: col.owner,
        reason: "第三方撤回交易环抵押物，筹码/资产必须由原主收回",
        related_record_id: rec.id, source: "collateral_withdrawal",
      });
      if (settlementId) reclaim.settlement_id = settlementId;
      return rec;
    }

    ringLine(rec, leg, ringId, runId) {
      return {
        record_id: rec.id, ring_id: ringId, ring_run_id: runId,
        contract_id: leg.contract_id || rec.contract_id || null, leg_id: leg.id || null,
        asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
        from_player: leg.from, from_player_name: this.playerName(leg.from),
        to_player: leg.to, to_player_name: this.playerName(leg.to),
        owner_player: leg.from, public_time: rec.public_time,
      };
    }

    classifyRingShortage(minring, exc) {
      if (!(exc instanceof InsufficientStock)) return null;
      let contractId = null;
      for (const contract of minring.contracts) {
        for (const leg of contract.legs) {
          if (leg.from === exc.owner && leg.asset === exc.asset) { contractId = contract.id; break; }
        }
      }
      return { owner: exc.owner, contract_id: contractId || minring.cycle[0],
        shortfall: { asset: exc.asset, required: exc.need, available: exc.have, missing: exc.missing } };
    }

    runRing(ringId, mode, publicTime, roundNo, bridge) {
      mode = mode || "simultaneous";
      roundNo = roundNo || 1;
      const ringDef = this.ringsDef[ringId];
      const when = publicTime || ringDef.run_time || "1970-01-01T00:00:00+08:00";
      this.ringRunCount += 1;
      const runId = `RR-${String(this.ringRunCount).padStart(2, "0")}`;
      const minring = findMinimalRing(ringDef.contracts);
      if (!minring) throw new Error(`环 ${ringId} 未检测到依赖环`);
      this.addRecord("ring_detected", "SYSTEM", when,
        `识别交易环 ${ringId} 最小环：${minring.cycle.join(" → ")}（环长 ${minring.length}）`,
        roundNo, { ring_id: ringId, ring_run_id: runId, cycle: minring.cycle, ring_length: minring.length });
      if (mode === "simultaneous") return this.ringSimultaneous(ringDef, minring, runId, when, roundNo);
      if (mode === "split_return") return this.ringSplitReturn(ringDef, minring, runId, when, roundNo, !!bridge);
      throw new Error(`未知清算模式：${mode}`);
    }

    ringSimultaneous(ringDef, minring, runId, when, roundNo) {
      const legs = ringLegs(minring);
      const invCheck = verifyMinimalRingInventory(this.ledger, minring);
      let feasible = true, shortage = null;
      try { this.ledger.assertBatchFeasible(legs); }
      catch (exc) { feasible = false; shortage = this.classifyRingShortage(minring, exc); }

      const report = {
        ring_run_id: runId, ring_id: ringDef.id, mode: "simultaneous", cycle: minring.cycle,
        round: roundNo, public_time: when, inventory_check: invCheck,
        delivered: [], reclaims: [], rollbacks: [], failed_contracts: [],
      };
      if (!feasible) {
        const fcId = shortage ? shortage.contract_id : minring.cycle[0];
        const owner = shortage ? shortage.owner : "SYSTEM";
        const shortfall = shortage ? shortage.shortfall : null;
        this.addRecord("ring_failed", owner, when,
          `多方同时清算拒绝环 ${ringDef.id}：${shortfall ? shortfall.asset : ""} 缺货，整环原子失败、零交割`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId, failed_contract_id: fcId, shortfall });
        if (shortfall) {
          const breachRec = this.addRecord("breach", owner, when,
            `违约归入第 ${roundNo} 轮：${this.playerName(owner)} 在环 ${ringDef.id} 中缺 ${this.assetName(shortfall.asset)}`
            + `（需 ${shortfall.required}，仅有 ${shortfall.available}）`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: fcId,
              breach_of: fcId, reason: "ring_shortage", shortfall, failed_contract_transferred: 0 });
          this.breaches.push(breachRec);
        }
        report.status = "rejected_shortage";
        report.failed_contracts = [{
          contract_id: fcId, owner_player: owner, shortfall,
          transferred_qty: 0, transferred_legs: 0,
          rule: "失败合同不转移半份资源：整约原子失败，任何一条腿都不交割",
        }];
        report.breach_ids = this.breaches.filter((b) => b.ring_run_id === runId).map((b) => b.id);
        this.reports[runId] = report;
        return report;
      }
      const applied = this.ledger.applyAtomicBatch(legs);
      legs.forEach((leg, i) => {
        const rec = this.addRecord("delivery", leg.from, when,
          `[同时清算] ${this.playerName(leg.from)} 交割 ${this.assetName(leg.asset)}×${leg.qty} → ${this.playerName(leg.to)}`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: leg.contract_id, leg_id: leg.id || null,
            asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
            from_player: leg.from, to_player: leg.to, status: "delivered", settlement_mode: "simultaneous" });
        report.delivered.push(this.ringLine(rec, leg, ringDef.id, runId));
      });
      report.status = "settled_simultaneous";
      report.breach_ids = [];
      this.reports[runId] = report;
      return report;
    }

    rollbackRingBatch(executed, bridgeDraws, runId, when, roundNo, report, bridgeCol, bridgeFundedLegs) {
      for (const contractRun of executed.slice().reverse()) {
        const cid = contractRun.contract_id;
        const recById = Object.fromEntries(this.records.map((r) => [r.id, r]));
        for (const recId of contractRun.leg_records.slice().reverse()) {
          const rec = recById[recId];
          const leg = { from: rec.from_player, to: rec.to_player, asset: rec.asset, qty: rec.qty };
          this.ledger.reverse(leg);
          const rev = this.addRecord("reversal", rec.from_player, when,
            `[拆约返还] 冲销 ${cid} 的 ${this.assetName(rec.asset)}×${rec.qty} 交割，资产原路退回 ${this.playerName(rec.from_player)}`,
            roundNo, { ring_run_id: runId, contract_id: cid, reverses_record_id: recId,
              asset: rec.asset, qty: rec.qty, from_player: rec.to_player, to_player: rec.from_player, status: "reversed" });
          report.rollbacks.push({ reversal_record_id: rev.id, reverses_record_id: recId,
            asset: rec.asset, qty: rec.qty, return_to: rec.from_player });
          const isBridgeLeg = [...bridgeFundedLegs].some((key) =>
            key[0] === cid && key[1] === (rec.leg_id || null) && key[4] === rec.asset && key[5] === rec.qty);
          if (!isBridgeLeg) {
            const rcl = this.addReclaim(when, {
              asset: rec.asset, qty: rec.qty, original_owner: rec.from_player,
              current_holder: rec.from_player,
              reason: `拆约返还：环内 ${cid} 失败，已交割资产必须原主收回`,
              related_record_id: rev.id, source: "split_rollback",
            });
            report.reclaims.push(rcl.id);
          }
        }
      }
      for (const draw of bridgeDraws.slice().reverse()) {
        if (this.ledger.balance(draw.borrower, draw.asset) >= draw.qty) {
          this.ledger.transfer(draw.borrower, draw.from, draw.asset, draw.qty);
          const ownerName = bridgeCol ? this.playerName(bridgeCol.owner) : "系统";
          const rev = this.addRecord("reversal", bridgeCol ? bridgeCol.owner : "SYSTEM", when,
            `[拆约返还] 桥接抵押 ${this.assetName(draw.asset)}×${draw.qty} 退回托管账户，恢复第三方 ${ownerName} 的抵押物`,
            roundNo, { ring_run_id: runId, reverses_record_id: draw.record_id, asset: draw.asset,
              qty: draw.qty, bridge: true, from_player: draw.borrower, to_player: draw.from, status: "reversed" });
          report.rollbacks.push({ reversal_record_id: rev.id, reverses_record_id: draw.record_id,
            asset: draw.asset, qty: draw.qty, return_to: draw.from });
          const rcl = this.addReclaim(when, {
            asset: draw.asset, qty: draw.qty, original_owner: bridgeCol.owner,
            current_holder: draw.from, reason: "拆约返还：桥接的第三方抵押筹码必须由原主收回",
            related_record_id: rev.id, source: "collateral_rollback",
          });
          report.reclaims.push(rcl.id);
        }
      }
    }

    ringSplitReturn(ringDef, minring, runId, when, roundNo, bridge) {
      const contractsById = Object.fromEntries(ringDef.contracts.map((c) => [c.id, c]));
      const order = ringDef.split_order || minring.cycle;
      const bridgeCol = bridge ? this.collateralDef[ringDef.bridge_collateral] : null;
      const escrow = bridgeCol ? bridgeCol.account : null;
      const allRingLegs = ringLegs(minring);
      const report = {
        ring_run_id: runId, ring_id: ringDef.id, mode: "split_return", cycle: minring.cycle,
        round: roundNo, public_time: when, order, bridge_enabled: !!bridgeCol,
        delivered: [], reclaims: [], rollbacks: [], failed_contracts: [], breach_ids: [], negative_steps: 0,
      };
      const executed = [];
      const bridgeDraws = [];
      const bridgeFundedLegs = new Set();

      for (const cid of order) {
        const contract = contractsById[cid];
        const legs = contract.legs;
        const probe = new Ledger(this.ledger.snapshot());
        const plannedBridges = [];
        let planOk = true, failure = null;
        for (const leg of legs) {
          const have = probe.balance(leg.from, leg.asset);
          const need = parseInt(leg.qty, 10);
          if (have < need) {
            const short = need - have;
            if (bridgeCol && probe.balance(escrow, leg.asset) >= short) {
              plannedBridges.push({ from: escrow, to: leg.from, asset: leg.asset, qty: short });
              bridgeFundedLegs.add([cid, leg.id || null, leg.from, leg.to, leg.asset, need]);
              probe.transfer(escrow, leg.from, leg.asset, short);
            } else {
              failure = { owner: leg.from, asset: leg.asset, required: need, available: have, missing: short };
              planOk = false; break;
            }
          }
          try { probe.transfer(leg.from, leg.to, leg.asset, need); }
          catch (e) {
            planOk = false;
            failure = { owner: leg.from, asset: leg.asset, required: need,
              available: probe.balance(leg.from, leg.asset),
              missing: need - probe.balance(leg.from, leg.asset) };
            break;
          }
        }

        if (!planOk) {
          let globalFeasible = true;
          try { this.ledger.assertBatchFeasible(allRingLegs); } catch (e) { globalFeasible = false; }
          const fc = { contract_id: cid, owner_player: failure.owner, shortfall: failure,
            transferred_qty: 0, transferred_legs: 0,
            rule: "失败合同不转移半份资源：缺货腿导致整约原子失败" };
          report.failed_contracts.push(fc);
          if (globalFeasible) {
            fc.kind = "cycle_deadlock";
            this.addRecord("deadlock", "SYSTEM", when,
              `拆约返还按顺序 ${order.join(",")} 履行到 ${cid} 时无资源可启动：依赖环 ${minring.cycle.join("→")} 没有天然起点，严格逐笔台账会卡住；多方同时清算可整环原子解开。本合同零转移。`,
              roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: cid, cycle: minring.cycle });
            this.rollbackRingBatch(executed, bridgeDraws, runId, when, roundNo, report, bridgeCol, bridgeFundedLegs);
            report.status = "deadlocked_cycle";
            this.reports[runId] = report;
            return report;
          }
          const breachRec = this.addRecord("breach", failure.owner, when,
            `违约归入第 ${roundNo} 轮：拆约履行到 ${cid} 时 ${this.playerName(failure.owner)} 的 ${this.assetName(failure.asset)}`
            + ` 需 ${failure.required} 仅有 ${failure.available}，该合同零转移并触发拆约返还`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: cid, breach_of: cid,
              reason: "ring_shortage", shortfall: failure, failed_contract_transferred: 0 });
          this.breaches.push(breachRec);
          report.breach_ids.push(breachRec.id);
          this.rollbackRingBatch(executed, bridgeDraws, runId, when, roundNo, report, bridgeCol, bridgeFundedLegs);
          report.status = "rolled_back_after_failure";
          this.reports[runId] = report;
          return report;
        }

        const contractRun = { contract_id: cid, leg_records: [], bridge_records: [] };
        for (const br of plannedBridges) {
          this.ledger.transfer(br.from, br.to, br.asset, br.qty);
          const brec = this.addRecord("bridge_funding", bridgeCol.owner, when,
            `以第三方 ${this.playerName(bridgeCol.owner)} 的抵押 ${this.assetName(br.asset)}×${br.qty} 桥接出资给 ${this.playerName(br.to)}（环内周转，须归还）`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: cid, asset: br.asset,
              qty: br.qty, from_player: br.from, to_player: br.to, original_owner: bridgeCol.owner, conditional: true });
          bridgeDraws.push({ ...br, record_id: brec.id, borrower: br.to });
          contractRun.bridge_records.push(brec.id);
        }
        for (const leg of legs) {
          this.ledger.transfer(leg.from, leg.to, leg.asset, leg.qty);
          const rec = this.addRecord("delivery", leg.from, when,
            `[拆约履行·${cid}] ${this.playerName(leg.from)} 交割 ${this.assetName(leg.asset)}×${leg.qty} → ${this.playerName(leg.to)}`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: cid, leg_id: leg.id || null,
              asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
              from_player: leg.from, to_player: leg.to, status: "delivered", settlement_mode: "split_return" });
          report.delivered.push(this.ringLine(rec, { ...leg, contract_id: cid }, ringDef.id, runId));
          contractRun.leg_records.push(rec.id);
        }
        executed.push(contractRun);
      }

      for (const draw of bridgeDraws) {
        if (this.ledger.balance(draw.borrower, draw.asset) >= draw.qty) {
          this.ledger.transfer(draw.borrower, escrow, draw.asset, draw.qty);
          this.addRecord("bridge_repay", draw.borrower, when,
            `环内回款到位，${this.playerName(draw.borrower)} 偿还抵押桥接 ${this.assetName(draw.asset)}×${draw.qty} 回托管账户`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, asset: draw.asset, qty: draw.qty,
              from_player: draw.borrower, to_player: escrow, original_owner: bridgeCol.owner });
        } else {
          const item = this.addReclaim(when, { asset: draw.asset, qty: draw.qty, original_owner: bridgeCol.owner,
            current_holder: draw.borrower, reason: "桥接抵押未能偿还，必须原主收回", source: "bridge_outstanding" });
          report.reclaims.push(item.id);
        }
      }
      report.status = "settled_split_return";
      this.reports[runId] = report;
      return report;
    }

    runScript() {
      for (const action of this.spec.script || []) {
        if (action.action === "sign") this.sign(action.treaty, action.player, action.time);
        else if (action.action === "terminate_notice") this.deliverTerminationNotice(action.treaty, action.by, action.time);
        else if (action.action === "settle") this.settle(action.settlement, action.time);
        else if (action.action === "pledge_collateral") this.pledgeCollateral(action.collateral, action.time);
        else if (action.action === "withdraw_collateral") this.withdrawCollateral(action.collateral, action.time, action.settlement_id);
        else if (action.action === "run_ring") this.runRing(action.ring, action.mode, action.time, action.round, action.bridge);
        else if (action.action === "wait") { /* noop */ }
        else throw new Error(`未知脚本动作：${action.action}`);
      }
      return this;
    }

    result() {
      return {
        key: this.spec.key, title: this.spec.title, input_hash: this.input_hash,
        balances: this.ledger.balances, records: this.records, breaches: this.breaches,
        notices: this.notices, settlements: Object.values(this.settlementState),
        reports: Object.values(this.reports), reclaims: this.reclaims,
        treaty_state: this.treatyState, session_terminated_at: this.sessionTerminatedAt, seq: this.seq,
      };
    }

    toSaveEnvelope(savedAt) {
      return {
        format: "negotreaty-save", format_version: 1, saved_at: savedAt || new Date().toISOString(),
        scenario_key: this.spec.key, scenario_title: this.spec.title, input_hash: this.input_hash,
        input_spec: this.spec,
        state: {
          balances: this.ledger.balances, seq: this.seq, records: this.records, notices: this.notices,
          treaty_state: this.treatyState, settlement_state: this.settlementState,
          collateral_state: this.collateralState, reclaims: this.reclaims, reports: this.reports,
          ring_run_count: this.ringRunCount, session_terminated_at: this.sessionTerminatedAt,
          reclaim_seq: this._reclaimSeq,
        },
      };
    }
  }

  function sessionFromEnvelope(envelope) {
    const session = new Session(envelope.input_spec);
    const state = envelope.state;
    session.ledger = new Ledger(state.balances);
    session.seq = state.seq;
    session.records = state.records;
    session.notices = state.notices || [];
    session.treatyState = state.treaty_state;
    session.settlementState = state.settlement_state || {};
    session.collateralState = state.collateral_state || session.collateralState;
    session.reclaims = state.reclaims || [];
    session.reports = state.reports || {};
    session.ringRunCount = state.ring_run_count || 0;
    session.sessionTerminatedAt = state.session_terminated_at || null;
    session._reclaimSeq = state.reclaim_seq != null ? state.reclaim_seq : session.reclaims.length;
    session.breaches = session.records.filter((r) => r.kind === "breach");
    return session;
  }

  function runSpec(spec) { return new Session(spec).runScript(); }

  // -------------------------------------------------------------- //
  // 规范化投影（与 Python summarize_result 同形状，供 parity 比对）
  // -------------------------------------------------------------- //

  function summarizeResult(result) {
    return {
      key: result.key,
      input_hash: result.input_hash,
      balances: result.balances,
      records: result.records.map((r) => ({
        id: r.id, seq: r.seq, kind: r.kind, round: r.round, owner_player: r.owner_player,
        public_time: r.public_time,
        treaty_id: r.treaty_id || null, settlement_id: r.settlement_id || null,
        ring_run_id: r.ring_run_id || null, contract_id: r.contract_id || null,
        status: r.status || null, asset: r.asset || null, qty: r.qty == null ? null : r.qty,
        from_player: r.from_player || null, to_player: r.to_player || null,
        resolved_settlement: r.resolved_settlement || null,
        affected_settlement: r.affected_settlement || null,
        failed_contract_transferred: r.failed_contract_transferred == null ? null : r.failed_contract_transferred,
        reverses_record_id: r.reverses_record_id || null,
      })),
      settlements: result.settlements.map((s) => ({ id: s.id, status: s.status, settle_time: s.settle_time })),
      reports: result.reports.map((rp) => ({
        ring_run_id: rp.ring_run_id || null, settlement_id: rp.settlement_id || null,
        mode: rp.mode || null, status: rp.status, cycle: rp.cycle || null, order: rp.order || null,
        delivered_count: (rp.delivered || []).length,
        delivered_keys: (rp.delivered || []).map((d) =>
          `${d.contract_id || d.treaty_id}:${d.asset}x${d.qty}:${d.from_player}->${d.to_player}`),
        reclaim_ids: [...(rp.reclaims || [])],
        rollback_count: (rp.rollbacks || []).length,
        failed_contracts: rp.failed_contracts || [],
        inventory_passed: rp.inventory_check ? rp.inventory_check.passed : null,
      })),
      reclaims: result.reclaims.map((r) => ({
        id: r.id, asset: r.asset, qty: r.qty, original_owner: r.original_owner,
        current_holder: r.current_holder, source: r.source,
      })),
      breach_count: result.breaches.length,
      breach_owners: result.breaches.map((b) => b.owner_player),
      session_terminated_at: result.session_terminated_at,
    };
  }

  // -------------------------------------------------------------- //
  // JS 侧独立复算（图形入口“复算核对”按钮使用）
  // -------------------------------------------------------------- //

  const MONETARY_KINDS = new Set(["pledge", "withdraw_collateral", "delivery", "reversal", "bridge_funding", "bridge_repay"]);

  function replayRecords(spec, records) {
    const ledger = new Ledger(deepCopy(spec.initial_inventory || {}));
    for (const acct of spec.accounts || []) ledger.balances[acct.id] = ledger.balances[acct.id] || {};
    const errors = [];
    const ordered = records.slice().sort((a, b) => a.seq - b.seq);
    let i = 0;
    while (i < ordered.length) {
      const rec = ordered[i];
      if (rec.kind === "delivery" && rec.settlement_mode === "simultaneous" && rec.ring_run_id) {
        const rid = rec.ring_run_id;
        const group = [];
        let j = i;
        while (j < ordered.length && ordered[j].kind === "delivery" &&
               ordered[j].ring_run_id === rid && ordered[j].settlement_mode === "simultaneous") {
          group.push(ordered[j]); j++;
        }
        try {
          ledger.applyAtomicBatch(group.map((r) => ({ from: r.from_player, to: r.to_player, asset: r.asset, qty: r.qty })));
        } catch (e) { errors.push({ record_id: group[0].id, kind: "atomic_batch", error: e.message }); }
        i = j; continue;
      }
      if (MONETARY_KINDS.has(rec.kind)) {
        try {
          if (rec.kind === "pledge") ledger.transfer(rec.original_owner, rec.escrow, rec.asset, rec.qty);
          else if (rec.kind === "withdraw_collateral") ledger.transfer(rec.escrow, rec.original_owner, rec.asset, rec.qty);
          else ledger.transfer(rec.from_player, rec.to_player, rec.asset, rec.qty);
        } catch (e) { errors.push({ record_id: rec.id, kind: rec.kind, error: e.message }); }
      }
      i++;
    }
    return { ok: !errors.length, errors, balances: ledger.balances, non_negative: ledger.allNonNegative() };
  }

  function verifyTwoPlayer(spec, result) {
    const checks = [];
    const push = (name, ok, detail) => checks.push({ check: name, pass: !!ok, detail: String(detail) });
    const records = result.records;
    const deliveries = records.filter((r) => r.kind === "delivery" && r.settlement_id);
    const expAfter = buildTwoPlayerExpectation(spec);
    push("delivery_line_count", deliveries.length === expAfter.delivery_lines.length,
      `实测 ${deliveries.length} 条，复算 ${expAfter.delivery_lines.length} 条`);
    const actKeys = deliveries.map((r) =>
      `${r.settlement_id}|${r.treaty_id}|${r.leg_id || null}|${r.asset}|${r.qty}|${r.from_player}->${r.to_player}|${r.public_time}`).sort();
    const expKeys = expAfter.delivery_lines.map((l) =>
      `${l.settlement_id}|${l.treaty_id}|${l.leg_id || null}|${l.asset}|${l.qty}|${l.from_player}->${l.to_player}|${l.public_time}`).sort();
    push("delivery_lines_match", JSON.stringify(actKeys) === JSON.stringify(expKeys), "交割行与独立推演一致");
    const ownerBad = deliveries.filter((r) => r.owner_player !== r.from_player).map((r) => r.id);
    push("record_owner_is_deliverer", !ownerBad.length, `所属玩家标注错误：${ownerBad.join(",") || "无"}`);
    const termRecs = records.filter((r) => r.kind === "termination");
    const actTerm = [...new Set(termRecs.map((r) => r.affected_settlement))].sort();
    const expTerm = expAfter.settlements.filter((e) => e.status === "termination_settlement").map((e) => e.settlement_id).sort();
    push("termination_affected_settlement", JSON.stringify(actTerm) === JSON.stringify(expTerm),
      `解约影响 实测=${actTerm.join(",")} 复算=${expTerm.join(",")}`);
    push("final_balances_match", JSON.stringify(result.balances) === JSON.stringify(expAfter.final_balances), "终态余额与复算一致");
    const audit = replayRecords(spec, records);
    push("record_replay_no_negative", audit.ok && audit.non_negative, `重放错误=${JSON.stringify(audit.errors)}`);
    push("record_replay_balance_match", JSON.stringify(audit.balances) === JSON.stringify(result.balances), "记录重放终态与实测一致");
    return { ok: checks.every((c) => c.pass), checks };
  }

  function buildTwoPlayerExpectation(spec) {
    const settlements = spec.settlements.slice().sort((a, b) => parseTime(a.cutoff_time) - parseTime(b.cutoff_time));
    const treaties = Object.fromEntries(spec.treaties.map((t) => [t.id, t]));
    const signatures = {};
    for (const t of spec.treaties) signatures[t.id] = {};
    const notices = [];
    for (const a of spec.script || []) {
      if (a.action === "sign") signatures[a.treaty][a.player] = a.time;
      if (a.action === "terminate_notice") {
        const t = parseTime(a.time).getTime();
        let target = null;
        for (const s of settlements) if (parseTime(s.cutoff_time).getTime() >= t) { target = s.id; break; }
        notices.push({ treaty: a.treaty, by: a.by, time: a.time, target });
      }
    }
    const expectedSettlements = [];
    const lines = [];
    const ledger = new Ledger(deepCopy(spec.initial_inventory || {}));
    let terminatedAt = null;
    for (const s of settlements) {
      const targeting = notices.filter((n) => n.target === s.id);
      const entry = { settlement_id: s.id, status: null, deliveries: [], termination_by: null };
      if (terminatedAt) entry.status = "skipped_session_terminated";
      else if (targeting.length) {
        const n = targeting.slice().sort((a, b) => parseTime(a.time) - parseTime(b.time))[0];
        terminatedAt = s.id; entry.status = "termination_settlement"; entry.termination_by = n.by;
      } else {
        entry.status = "executed";
        for (const tid of s.treaty_ids) {
          const treaty = treaties[tid];
          const committed = treaty.parties.every((p) => signatures[tid][p]);
          if (!committed) { entry.status = "blocked_not_committed"; continue; }
          for (const leg of treaty.terms) {
            ledger.transfer(leg.from, leg.to, leg.asset, leg.qty);
            const line = { settlement_id: s.id, treaty_id: tid, leg_id: leg.id || null, asset: leg.asset,
              qty: parseInt(leg.qty, 10), from_player: leg.from, to_player: leg.to,
              owner_player: leg.from, public_time: s.settle_time };
            entry.deliveries.push(line); lines.push(line);
          }
        }
      }
      expectedSettlements.push(entry);
    }
    return { notices, settlements: expectedSettlements, delivery_lines: lines,
      final_balances: ledger.balances, terminated_at: terminatedAt };
  }

  function verifyResult(spec, result) {
    if ((spec.key || "").indexOf("two_player") === 0) return verifyTwoPlayer(spec, result);
    const audit = replayRecords(spec, result.records);
    const balanceMatch = JSON.stringify(audit.balances) === JSON.stringify(result.balances);
    return { ok: audit.ok && audit.non_negative && balanceMatch,
      checks: [
        { check: "record_replay_no_negative", pass: audit.ok && audit.non_negative, detail: JSON.stringify(audit.errors) },
        { check: "record_replay_balance_match", pass: balanceMatch, detail: "记录重放终态与实测一致" },
      ] };
  }

  // -------------------------------------------------------------- //
  // 保存信封 / 恢复
  // -------------------------------------------------------------- //

  function saveEnvelope(session, savedAt) { return session.toSaveEnvelope(savedAt); }
  function loadEnvelopeJson(text) {
    const envelope = JSON.parse(text);
    if (envelope.format !== "negotreaty-save") throw new Error("不是协商条约存档");
    return envelope;
  }
  function verifyBinding(envelope) {
    const expected = digest(envelope.input_spec);
    const records = envelope.state.records;
    const checks = [];
    const add = (name, ok, detail) => checks.push({ check: name, pass: !!ok, detail: String(detail) });
    add("envelope_input_hash", envelope.input_hash === expected, `envelope=${envelope.input_hash} recomputed=${expected}`);
    const badInput = records.filter((r) => r.input_hash !== expected).map((r) => r.id);
    add("records_input_binding", !badInput.length, `未绑定原输入：${badInput.join(",") || "无"}`);
    const badDigest = [];
    for (const rec of records) {
      const stored = rec.record_digest;
      const recomputed = digest(Object.fromEntries(Object.entries(rec).filter(([k]) => k !== "record_digest")));
      if (stored !== recomputed) badDigest.push(rec.id);
    }
    add("record_digest_chain", !badDigest.length, `摘要失败：${badDigest.join(",") || "无"}`);
    const seqs = records.map((r) => r.seq);
    add("record_seq_contiguous", seqs.every((s, i) => s === i + 1), "seq 连续");
    return { ok: checks.every((c) => c.pass), input_hash: expected, record_count: records.length, checks };
  }

  return {
    version: "1.0.0",
    sha256Hex, canonicalJson, digest,
    Ledger, Session, runSpec, sessionFromEnvelope,
    buildCanonicalSpecs, buildTwoPlayerSpec, buildRingSpec,
    summarizeResult, verifyResult, verifyTwoPlayer, buildTwoPlayerExpectation,
    replayRecords, saveEnvelope, loadEnvelopeJson, verifyBinding,
    findMinimalRing, verifyMinimalRingInventory,
  };
});
