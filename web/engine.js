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
  function deepEqual(a, b) { return canonicalJson(a) === canonicalJson(b); }

  // -------------------------------------------------------------- //
  // 可执行政策画像（与 negotreaty/policy.py 逐字段对应）
  // -------------------------------------------------------------- //

  const POLICY_LEGACY = "legacy";
  const POLICY_CONFIRM_NET = "confirm_net_adjacent";
  const POLICY_STAGED_ESCROW = "staged_escrow_refund";

  const POLICY_PROFILES = {
    [POLICY_LEGACY]: {
      id: POLICY_LEGACY,
      label: "旧版流程（既有七局面原始语义）",
      confirmation: "sign_gate_once",
      clearing: "scripted",
      termination: "adjacent_settlement",
      staging: false,
      credentials: false,
      disclosure: "at_settlement",
      effective_point_rule: "affected_settlement.settle_time",
    },
    [POLICY_CONFIRM_NET]: {
      id: POLICY_CONFIRM_NET,
      label: "P1 一次确认再结算 · 相邻期限裁决",
      confirmation: "confirm_once_then_settle",
      clearing: "simultaneous_net",
      termination: "adjacent_settlement",
      staging: false,
      credentials: true,
      disclosure: "notice_record_then_credentials_at_settlement",
      effective_point_rule: "affected_settlement.settle_time",
    },
    [POLICY_STAGED_ESCROW]: {
      id: POLICY_STAGED_ESCROW,
      label: "P2 阶段保留可撤销交换 · 托管即时退回",
      confirmation: "staged_revocable_deposits",
      clearing: "escrow_release",
      termination: "escrow_refund_immediate",
      staging: true,
      credentials: true,
      disclosure: "private_receipts_at_exit_then_public_credential",
      effective_point_rule: "termination_notice.public_time",
    },
  };

  const DEFAULT_COMPARISON_PROFILE = POLICY_STAGED_ESCROW;
  const P1_PROFILE = POLICY_CONFIRM_NET;
  const P2_PROFILE = POLICY_STAGED_ESCROW;

  function resolvePolicy(policy, spec) {
    if (policy && typeof policy === "object") {
      const profile = deepCopy(policy);
      if (!profile.id) profile.id = "custom";
      return profile;
    }
    const pid = policy || (spec && spec.default_policy) || POLICY_LEGACY;
    if (!Object.prototype.hasOwnProperty.call(POLICY_PROFILES, pid)) {
      throw new Error(`未知政策画像：${pid}（可选：${Object.keys(POLICY_PROFILES).sort()}）`);
    }
    return deepCopy(POLICY_PROFILES[pid]);
  }

  function profileIds() { return Object.keys(POLICY_PROFILES); }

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

  // 与 ring.py net_position_legs 逐行对应：按资产聚合净头寸，确定性贪心配对。
  function netPositionLegs(legs) {
    const byAsset = {};
    for (const leg of legs) (byAsset[leg.asset] = byAsset[leg.asset] || []).push(leg);

    const netLegs = [];
    const summary = {};
    for (const asset of Object.keys(byAsset).sort()) {
      const assetLegs = byAsset[asset];
      const pos = {};
      for (const leg of assetLegs) {
        pos[leg.from] = (pos[leg.from] || 0) - parseInt(leg.qty, 10);
        pos[leg.to] = (pos[leg.to] || 0) + parseInt(leg.qty, 10);
      }
      const payerQ = {};
      const receiverQ = {};
      for (const [p, v] of Object.entries(pos)) {
        if (v < 0) payerQ[p] = -v;
        if (v > 0) receiverQ[p] = v;
      }
      const porder = Object.keys(payerQ).sort();
      const rorder = Object.keys(receiverQ).sort();

      function attribute(payer) {
        const cands = assetLegs.filter((l) => l.from === payer && l.asset === asset);
        cands.sort((a, b) => (parseInt(b.qty, 10) - parseInt(a.qty, 10))
          || String(a.id || "").localeCompare(String(b.id || "")));
        return cands[0] || {};
      }

      let assetNetCount = 0;
      let assetNetQty = 0;
      while (porder.length && rorder.length) {
        const payer = porder[0];
        const receiver = rorder[0];
        const qty = Math.min(payerQ[payer], receiverQ[receiver]);
        const src = attribute(payer);
        const grossContracts = [...new Set(assetLegs
          .filter((l) => l.from === payer && l.asset === asset)
          .map((l) => String(l.contract_id)))] .sort();
        netLegs.push({
          from: payer, to: receiver, asset, qty: parseInt(qty, 10),
          contract_id: src.contract_id, leg_id: src.id || null,
          net_settlement: true, gross_contract_ids: grossContracts,
        });
        assetNetCount += 1;
        assetNetQty += parseInt(qty, 10);
        payerQ[payer] -= qty;
        receiverQ[receiver] -= qty;
        if (payerQ[payer] === 0) porder.shift();
        if (receiverQ[receiver] === 0) rorder.shift();
      }

      const grossQty = assetLegs.reduce((s, l) => s + parseInt(l.qty, 10), 0);
      summary[asset] = {
        net_positions: Object.fromEntries(Object.keys(pos).sort().map((p) => [p, parseInt(pos[p], 10)])),
        gross_leg_count: assetLegs.length,
        gross_qty: grossQty,
        net_leg_count: assetNetCount,
        net_qty: assetNetQty,
        offset_qty: grossQty - assetNetQty,
      };
    }
    netLegs.sort((a, b) => (a.asset.localeCompare(b.asset)) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    return [netLegs, summary];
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

  const EXT_CLAUSE = {
    clause_id: "EC-EXT-02",
    title: "双人局延长条约提前解约条款",
    text: "本条款适用于在原约 EC-2P-01 之上成立的延长条约：任一方在双方均同意延长后"
      + "送达反悔/解约通知。通知影响第一个截止时间不早于送达时间的结算；"
      + "若运行「一次确认再结算」政策，解约在受影响结算时点生效、生效前不发生交换；"
      + "若运行「阶段保留可撤销交换」政策，双方已缴存的交换资源在通知送达时点"
      + "原路退回，解约即时生效。两种规程均出具双方可见的公共凭据与仅当事方可见的"
      + "私有回执，已完成的原约 S1 交割不溯及、不回滚。",
    rule: "first_settlement_with_cutoff_at_or_after_notice",
  };

  const EXT_RENEDGE_KEY = "two_player_extension_renedge";

  function buildExtensionRenedgeSpec() {
    return {
      spec_version: "1.1",
      key: EXT_RENEDGE_KEY,
      default_policy: "confirm_net_adjacent",
      policy_fixture: true,
      title: "双人局·延长同意与一方反悔（P1/P2 生效点验收固定局）",
      description: "原约 TE1（晨市布匹换粮食，S1 截止 09:30、09:40 结算）已完成交割；"
        + "双方 13:40/13:45 分别同意延长 TE2（午后丝绸换筹码，S3 截止 14:00、"
        + "14:10 结算），13:50/13:51 完成阶段缴存，乙方 B 于 13:55 反悔并送达"
        + "提前解约通知。P1（一次确认再结算）把效力落在相邻 S3 的 14:10；"
        + "P2（阶段托管即时退回）在 13:55 即退回丝绸×1 与筹码×1 并即时退场。",
      input_provenance: {
        builder: "negotreaty.scenarios.build_extension_renedge_spec",
        source: "内置固定练习局面（无外部数据）；时点/库存/脚本均为代码常量",
        anchors: {
          S1_cutoff: "2026-12-04T09:30:00+08:00",
          S1_settle: "2026-12-04T09:40:00+08:00",
          extension_consent_A: "2026-12-04T13:40:00+08:00",
          extension_consent_B: "2026-12-04T13:45:00+08:00",
          stage_deposit_A: "2026-12-04T13:50:00+08:00",
          stage_deposit_B: "2026-12-04T13:51:00+08:00",
          renedge_notice_B: "2026-12-04T13:55:00+08:00",
          S3_cutoff: "2026-12-04T14:00:00+08:00",
          S3_settle: "2026-12-04T14:10:00+08:00",
        },
      },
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
      initial_inventory: {
        A: { cloth: 2, silk: 1 },
        B: { grain: 2, chip: 1 },
      },
      accounts: [],
      treaties: [
        { id: "TE1", title: "原约·晨市布匹换粮食（期限 P1）", parties: ["A", "B"], period: "P1",
          terms: [
            { id: "TE1-L1", from: "A", to: "B", asset: "cloth", qty: 2 },
            { id: "TE1-L2", from: "B", to: "A", asset: "grain", qty: 2 },
          ],
          early_termination: deepCopy(EC_CLAUSE) },
        { id: "TE2", title: "延长约·午后丝绸换筹码（延长期限 P3）", parties: ["A", "B"], period: "P3",
          extension_of: "TE1",
          terms: [
            { id: "TE2-L1", from: "A", to: "B", asset: "silk", qty: 1 },
            { id: "TE2-L2", from: "B", to: "A", asset: "chip", qty: 1 },
          ],
          early_termination: deepCopy(EXT_CLAUSE) },
      ],
      settlements: [
        { id: "S1", period: "P1", round: 1, cutoff_time: "2026-12-04T09:30:00+08:00",
          settle_time: "2026-12-04T09:40:00+08:00", treaty_ids: ["TE1"] },
        { id: "S3", period: "P3", round: 3, cutoff_time: "2026-12-04T14:00:00+08:00",
          settle_time: "2026-12-04T14:10:00+08:00", treaty_ids: ["TE2"] },
      ],
      script: [
        { action: "sign", treaty: "TE1", player: "A", time: "2026-12-04T09:05:00+08:00" },
        { action: "sign", treaty: "TE1", player: "B", time: "2026-12-04T09:06:00+08:00" },
        { action: "settle", settlement: "S1", time: "2026-12-04T09:40:00+08:00" },
        { action: "extension_consent", treaty: "TE2", player: "A", time: "2026-12-04T13:40:00+08:00" },
        { action: "extension_consent", treaty: "TE2", player: "B", time: "2026-12-04T13:45:00+08:00" },
        { action: "stage_deposit", treaty: "TE2", player: "A", time: "2026-12-04T13:50:00+08:00" },
        { action: "stage_deposit", treaty: "TE2", player: "B", time: "2026-12-04T13:51:00+08:00" },
        { action: "terminate_notice", treaty: "TE2", by: "B",
          time: "2026-12-04T13:55:00+08:00", reason: "extension_renedge" },
        { action: "settle", settlement: "S3", time: "2026-12-04T14:10:00+08:00" },
      ],
    };
  }

  function ringCollateralDef() {
    return [{ id: "COL1", name: "丁方质押筹码（交易环抵押物）", asset: "chip", qty: 2,
      owner: "D", account: "ESCROW_D", ring_id: "R1" }];
  }

  function buildRingWorldSpec(shortage) {
    shortage = !!shortage;
    return {
      spec_version: "1.1",
      key: shortage ? "policy_lab_ring_shortage" : "policy_lab_ring_normal",
      policy_fixture: true,
      title: "政策实验室环世界·" + (shortage ? "一方缺货（C 布匹 1/2）" : "正常最小三环"),
      description: "同一 R1 环与同一库存，分别用 simultaneous/net/escrow 三种交割实现实测。",
      input_provenance: {
        builder: "negotreaty.scenarios.build_ring_world_spec",
        source: "内置固定练习局面（无外部数据）",
        shortage_cloth_C: shortage ? 1 : 2,
      },
      players: [
        { id: "A", name: "甲方·林砚" },
        { id: "B", name: "乙方·周珩" },
        { id: "C", name: "丙方·陈渡" },
        { id: "D", name: "丁方·苏离（第三方）" },
      ],
      assets: [
        { id: "silk", name: "丝绸", unit: "匹" },
        { id: "grain", name: "粮食", unit: "袋" },
        { id: "cloth", name: "布匹", unit: "匹" },
        { id: "chip", name: "筹码", unit: "枚" },
      ],
      initial_inventory: {
        A: { silk: 2 },
        B: { grain: 2 },
        C: { cloth: shortage ? 1 : 2 },
        D: { chip: 2 },
      },
      accounts: [{ id: "ESCROW_D", name: "丁方抵押托管账户" }],
      treaties: [],
      settlements: [],
      rings: [ringDef()],
      collateral: ringCollateralDef(),
      script: [
        { action: "pledge_collateral", collateral: "COL1", time: "2026-12-04T11:00:00+08:00" },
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
      [EXT_RENEDGE_KEY]: buildExtensionRenedgeSpec(),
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
    constructor(spec, policy) {
      this.spec = spec;
      this.input_hash = digest(spec);
      this.policy = resolvePolicy(policy, spec);
      this.policyId = this.policy.id;
      this.playerNames = Object.fromEntries((spec.players || []).map((p) => [p.id, p.name || p.id]));
      this.assetNames = Object.fromEntries((spec.assets || []).map((a) => [a.id, a.name || a.id]));
      this.accountNames = Object.fromEntries((spec.accounts || []).map((a) => [a.id, a.name || a.id]));
      const initial = deepCopy(spec.initial_inventory || {});
      for (const acct of spec.accounts || []) initial[acct.id] = initial[acct.id] || {};
      this.ledger = new Ledger(initial);
      this.treaties = Object.fromEntries((spec.treaties || []).map((t) => [t.id, t]));
      this.settlementsDef = Object.fromEntries((spec.settlements || []).map((s) => [s.id, s]));
      this.ringsDef = Object.fromEntries((spec.rings || []).map((r) => [r.id, r]));
      this.collateralDef = Object.fromEntries((spec.collateral || []).map((c) => [c.id, c]));
      this.treatyState = {};
      for (const tid of Object.keys(this.treaties)) {
        this.treatyState[tid] = { signatures: {}, consents: {}, committed: false, committed_at: null, status: "draft" };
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
      this._credentialSeq = 0;
      this.staged = {};
      this.earlyExits = {};
    }

    playerName(pid) { return this.playerNames[pid] || this.accountNames[pid] || pid; }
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

    // -------------------------------------------------------------- //
    // 延长同意与阶段可撤销托管（政策 P1/P2 分叉点）
    // -------------------------------------------------------------- //

    grantExtension(treatyId, player, publicTime) {
      const treaty = this.treaties[treatyId];
      if (!treaty) throw new Error(`未知条约：${treatyId}`);
      if (!treaty.parties.includes(player)) throw new Error(`玩家 ${player} 不是条约 ${treatyId} 的当事方`);
      const state = this.treatyState[treatyId];
      const consents = state.consents || (state.consents = {});
      if (consents[player]) {
        return this.records.find((r) => r.kind === "extension_consent" && r.treaty_id === treatyId
          && r.consent_player === player);
      }
      consents[player] = publicTime;
      const rec = this.addRecord("extension_consent", player, publicTime,
        `${this.playerName(player)} 同意延长《${treaty.title}》（延长确认）`, 1,
        { treaty_id: treatyId, consent_player: player, extension_of: treaty.extension_of || null,
          policy_id: this.policyId });
      if (treaty.parties.every((p) => consents[p])) {
        state.committed = true;
        state.committed_at = Object.values(consents).sort().slice(-1)[0];
        state.status = "committed";
        this.addRecord("commit", "SYSTEM", state.committed_at,
          `《${treaty.title}》延长获双方同意，延长条约成立`, 1,
          { treaty_id: treatyId, phase: "extension", extension_of: treaty.extension_of || null,
            signers: Object.entries(consents).map(([p, t]) => ({ player: p, time: t, kind: "extension_consent" })) });
      }
      return rec;
    }

    stageDeposit(treatyId, publicTime, player) {
      const treaty = this.treaties[treatyId];
      if (!treaty) throw new Error(`未知条约：${treatyId}`);
      if (!this.policy.staging) {
        return [this.addRecord("stage_deferred", "SYSTEM", publicTime,
          `政策 ${this.policyId}（${this.policy.label}）：不设阶段托管，`
          + `《${treaty.title}》交换条件在结算生效前保留在各方手中`, 1,
          { treaty_id: treatyId, policy_id: this.policyId, applied: false })];
      }
      const escrow = `ESCROW_${treatyId}`;
      if (!this.accountNames[escrow]) this.accountNames[escrow] = `《${treaty.title}》阶段托管账户`;
      const bucket = this.staged[treatyId] || (this.staged[treatyId] = { escrow, deposits: [] });
      const recs = [];
      for (const leg of treaty.terms) {
        if (player != null && leg.from !== player) continue;
        this.ledger.transfer(leg.from, escrow, leg.asset, parseInt(leg.qty, 10));
        const rec = this.addRecord("escrow_deposit", leg.from, publicTime,
          `[阶段托管·可撤销] ${this.playerName(leg.from)} 将 `
          + `${this.assetName(leg.asset)}×${leg.qty} 缴存至 ${escrow}`
          + `（${treatyId} 延长交换；若一方退场即原路退回）`, 1,
          { treaty_id: treatyId, escrow, leg_id: leg.id || null,
            asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
            from_player: leg.from, to_player: escrow, policy_id: this.policyId,
            revocable: true, status: "deposited" });
        bucket.deposits.push({ record_id: rec.id, leg_id: leg.id || null,
          asset: leg.asset, qty: parseInt(leg.qty, 10), depositor: leg.from });
        recs.push(rec);
      }
      return recs;
    }

    // -------------------------------------------------------------- //
    // 分级解约凭据与分方记录视图 / 规程判定
    // -------------------------------------------------------------- //

    nextCredentialId(suffix) {
      this._credentialSeq += 1;
      return `XCR-${String(this._credentialSeq).padStart(3, "0")}-${suffix}`;
    }

    issueExitCredentials(treaty, notice, effectiveAt, procedure, refundLines, roundNo) {
      roundNo = roundNo == null ? 1 : roundNo;
      const treatyId = treaty.id;
      const parties = [...treaty.parties];
      const exiter = notice.by;
      const creds = [];

      const pubId = this.nextCredentialId("PUB");
      const pubRefunds = refundLines.map((line) => {
        const out = {};
        for (const k of ["asset", "asset_name", "qty", "owner", "record_id"]) if (k in line) out[k] = line[k];
        return out;
      });
      const pub = this.addRecord("exit_credential", "SYSTEM", effectiveAt,
        `解约凭据 ${pubId}（双方可见）：${this.playerName(exiter)} 就`
        + `《${treaty.title}》退场，适用规程 ${procedure}，生效时点 ${effectiveAt.slice(11, 16)}`,
        roundNo, { credential_id: pubId, visibility: "public", visible_to: parties,
          credential_scope: "joint_exit_certificate", treaty_id: treatyId, notice_id: notice.id,
          exiter, effective_at: effectiveAt, effective_basis: procedure,
          resolved_settlement: notice.resolved_settlement || null,
          procedure, refund_lines: pubRefunds, policy_id: this.policyId });
      creds.push(pub);

      for (const pid of parties) {
        const cid = this.nextCredentialId(`PRV-${pid}`);
        const ownLines = refundLines.filter((line) => line.owner === pid);
        const returnedDesc = ownLines.length
          ? ownLines.map((line) => `${this.assetName(line.asset)}×${line.qty}`).join("、")
          : "无（本规程在结算时点生效，生效前无缴存）";
        const priv = this.addRecord("exit_credential", pid, effectiveAt,
          `解约凭据 ${cid}（仅 ${this.playerName(pid)} 可见）：`
          + `《${treaty.title}》退场私有回执；本人实际退回 ${returnedDesc}；`
          + `规程 ${procedure}，生效 ${effectiveAt.slice(11, 16)}`,
          roundNo, { credential_id: cid, visibility: "private", visible_to: [pid],
            credential_scope: "party_receipt", treaty_id: treatyId, notice_id: notice.id,
            exiter, effective_at: effectiveAt, effective_basis: procedure,
            resolved_settlement: notice.resolved_settlement || null,
            procedure, own_refund_lines: deepCopy(ownLines), policy_id: this.policyId });
        creds.push(priv);
      }
      return creds;
    }

    partyRecordView(player) {
      const partyTreaties = new Set();
      for (const [tid, t] of Object.entries(this.treaties)) {
        if ((t.parties || []).includes(player)) partyTreaties.add(tid);
      }
      const partySids = new Set();
      for (const s of Object.values(this.settlementsDef)) {
        if ((s.treaty_ids || []).some((tid) => partyTreaties.has(tid))) partySids.add(s.id);
      }
      const visible = [];
      const lockedCredentials = [];
      for (const rec of this.records.slice().sort((a, b) => a.seq - b.seq)) {
        if (rec.kind === "exit_credential") {
          if ((rec.visible_to || []).includes(player)) visible.push(rec);
          else {
            lockedCredentials.push({
              record_id: rec.id, credential_id: rec.credential_id || null,
              visibility: rec.visibility, visible_to: rec.visible_to || [],
              title: rec.title, locked_for: player,
            });
          }
          continue;
        }
        const relevant = rec.owner_player === player
          || rec.from_player === player
          || rec.to_player === player
          || rec.consent_player === player
          || partyTreaties.has(rec.treaty_id)
          || partySids.has(rec.settlement_id);
        if (relevant) visible.push(rec);
      }
      return { player, player_name: this.playerName(player), records: visible,
        locked_credentials: lockedCredentials };
    }

    classifyTerminationProcedure(player) {
      const view = this.partyRecordView(player);
      const visible = view.records;
      const refundLines = [];
      for (const rec of visible) {
        if (rec.kind === "escrow_refund" && rec.to_player === player) {
          refundLines.push({
            record_id: rec.id, asset: rec.asset,
            asset_name: rec.asset_name || this.assetName(rec.asset),
            qty: parseInt(rec.qty, 10), from_player: rec.from_player || null,
            at: rec.public_time,
          });
        }
      }
      const escrowCred = visible.filter((r) => r.kind === "exit_credential"
        && r.procedure === POLICY_STAGED_ESCROW);
      const adjacentTerms = visible.filter((r) => r.kind === "termination"
        && r.effective_basis === "adjacent_settlement_cutoff_rule");
      const returned = {};
      for (const line of refundLines) returned[line.asset] = (returned[line.asset] || 0) + line.qty;

      const textEvidence = visible
        .filter((r) => ["escrow_refund", "exit_credential", "termination", "termination_notice"].includes(r.kind))
        .map((r) => ({ record_id: r.id, kind: r.kind, title: r.title,
          credential_id: r.credential_id || null, visibility: r.visibility || null }));

      let procedure;
      let conditions;
      if (refundLines.length || escrowCred.length) {
        procedure = POLICY_STAGED_ESCROW;
        conditions = [
          "可见记录中存在 escrow_refund 且接收方为本人（实际退还筹码）",
          "或可见 exit_credential.procedure=staged_escrow_refund（凭据文字自述规程）",
        ];
        if (!refundLines.length) conditions.push("注：凭据可见但本人名下无退款行（可能退款属于另一方）");
      } else if (adjacentTerms.length) {
        procedure = POLICY_CONFIRM_NET;
        conditions = [
          "可见 termination 记录的 effective_basis=adjacent_settlement_cutoff_rule",
          "可见记录中没有任何 escrow_refund 入账给本人（生效前无资源退回）",
        ];
      } else {
        procedure = "unknown";
        conditions = ["该方可见流水中缺少解约生效/退回证据，无法判定规程"];
      }

      return {
        player, player_name: this.playerName(player), procedure,
        rule: "visible_text_and_actual_returned_chips",
        conditions, text_evidence: textEvidence,
        returned_lines: refundLines, returned_chips: returned,
        balance_after: deepCopy(this.ledger.balances[player] || {}),
        locked_credentials: view.locked_credentials,
      };
    }

    applyStagedExit(treaty, notice, when) {
      const treatyId = treaty.id;
      const target = notice.resolved_settlement;
      const sdef = target ? this.settlementsDef[target] : null;
      const roundNo = sdef && sdef.round ? sdef.round : 1;
      const bucket = this.staged[treatyId];
      const refundLines = [];

      if (bucket) {
        for (const dep of bucket.deposits) {
          this.ledger.transfer(bucket.escrow, dep.depositor, dep.asset, dep.qty);
          const rrec = this.addRecord("escrow_refund", dep.depositor, when,
            `[托管即时退回] ${this.assetName(dep.asset)}×${dep.qty} `
            + `由托管账户 ${bucket.escrow} 原路退回 `
            + `${this.playerName(dep.depositor)}（${treatyId} 反悔退场）`,
            roundNo, { treaty_id: treatyId, escrow: bucket.escrow,
              asset: dep.asset, asset_name: this.assetName(dep.asset), qty: parseInt(dep.qty, 10),
              from_player: bucket.escrow, to_player: dep.depositor, original_owner: dep.depositor,
              reverses_record_id: dep.record_id, policy_id: this.policyId, status: "refunded" });
          this.addReclaim(when, {
            asset: dep.asset, qty: dep.qty, original_owner: dep.depositor,
            current_holder: dep.depositor,
            reason: "阶段托管解约：可撤销缴存在退场时点原路退回，资源必须回到原主",
            related_record_id: rrec.id, source: "staged_escrow_refund",
          });
          refundLines.push({
            asset: dep.asset, asset_name: this.assetName(dep.asset),
            qty: parseInt(dep.qty, 10), owner: dep.depositor, record_id: rrec.id,
          });
        }
      }

      this.treatyState[treatyId].status = "terminated";
      const clause = treaty.early_termination || {};
      const term = this.addRecord("termination", notice.by, when,
        `提前解约即时生效于送达时点 ${when.slice(11, 16)}：《${treaty.title}》按 `
        + `${this.policyId} 规程退场，阶段托管资源已原路退回`,
        roundNo, { treaty_id: treatyId, settlement_id: target || null,
          affected_settlement: target || null, notice_id: notice.id,
          clause_id: clause.clause_id || null, transferred_qty: 0,
          effective_at: when, effective_basis: "escrow_refund_immediate",
          procedure: this.policyId, refund_lines: deepCopy(refundLines), policy_id: this.policyId });
      if (target) {
        this.sessionTerminatedAt = target;
        this.earlyExits[target] = { at: when, notice_id: notice.id, treaty_ids: [treatyId] };
      }
      this.issueExitCredentials(treaty, notice, when, this.policyId, refundLines, roundNo);
      return term;
    }

    resolveTerminationTarget(noticeTime) {
      const t = parseTime(noticeTime).getTime();
      const candidates = Object.values(this.settlementsDef)
        .sort((a, b) => parseTime(a.cutoff_time).getTime() - parseTime(b.cutoff_time).getTime());
      for (const s of candidates) if (parseTime(s.cutoff_time).getTime() >= t) return s.id;
      return null;
    }

    deliverTerminationNotice(treatyId, by, publicTime, reason) {
      const treaty = this.treaties[treatyId];
      if (!treaty) throw new Error(`未知条约：${treatyId}`);
      const clause = treaty.early_termination || {};
      const target = this.resolveTerminationTarget(publicTime);
      const notice = {
        id: `NTC-${String(this.notices.length + 1).padStart(3, "0")}`,
        treaty_id: treatyId, by, time: publicTime, resolved_settlement: target,
        rule: clause.rule || "first_settlement_with_cutoff_at_or_after_notice",
        reason: reason || null,
      };
      this.notices.push(notice);
      const reasonText = reason ? `（理由：${reason}）` : "";
      const noticeRec = this.addRecord("termination_notice", by, publicTime,
        `${this.playerName(by)} 就《${treaty.title}》送达提前解约通知${reasonText}`, 1,
        { treaty_id: treatyId, notice_id: notice.id, resolved_settlement: target,
          clause_id: clause.clause_id || null, reason: reason || null,
          resolution: target ? `按条款 ${clause.clause_id || "EC"}：该通知影响结算 ${target}`
            : "通知晚于全部结算截止，无可影响的结算" });
      if (this.policy.termination === "escrow_refund_immediate") {
        this.applyStagedExit(treaty, notice, publicTime);
      }
      return noticeRec;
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
        early_exit_at: rt.early_exit_at || null,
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

      const early = this.earlyExits[settlementId];
      if (early) {
        rt.status = "skipped_early_refund_exit";
        rt.early_exit_at = early.at;
        this.addRecord("settlement", "SYSTEM", when,
          `结算 ${settlementId} 跳过：${early.at.slice(11, 16)} 反悔通知已按阶段托管退回规程`
          + `即时生效，已缴存资源原路退回，本结算不再履行待交换条件`,
          roundNo, { settlement_id: settlementId, status: rt.status, early_exit_at: early.at });
        for (const tid of rt.treaty_ids) {
          this.treatyState[tid].status = "skipped_session_terminated";
          this.addRecord("session_closed", "SYSTEM", when,
            `《${this.treaties[tid].title}》已于 ${early.at.slice(11, 16)} 即时退场，`
            + `结算 ${settlementId} 关闭（零新增交割）`,
            roundNo, { treaty_id: tid, settlement_id: settlementId });
        }
        const earlyReport = this.finalizeSettlementReport(rt);
        this.reports[settlementId] = earlyReport;
        return earlyReport;
      }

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
          const termFields = {};
          if (this.policy.credentials) {
            Object.assign(termFields, {
              effective_at: when,
              effective_basis: "adjacent_settlement_cutoff_rule",
              procedure: this.policyId,
              policy_id: this.policyId,
            });
          }
          this.addRecord("termination", notice.by, when,
            `提前解约生效于 ${settlementId}（${when.slice(11, 16)}）：《${treaty.title}》`
            + `待履行交换条件取消，不发生交割`,
            roundNo, Object.assign({ treaty_id: tid, settlement_id: settlementId,
              affected_settlement: settlementId, notice_id: notice.id,
              clause_id: clause.clause_id || null, transferred_qty: 0 }, termFields));
          if (this.policy.credentials) {
            this.issueExitCredentials(treaty, notice, when, this.policyId, [], roundNo);
          }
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
      if (mode === "net") return this.ringNet(ringDef, minring, runId, when, roundNo);
      if (mode === "escrow") return this.ringEscrow(ringDef, minring, runId, when, roundNo);
      if (mode === "split_return") return this.ringSplitReturn(ringDef, minring, runId, when, roundNo, !!bridge);
      throw new Error(`未知清算模式：${mode}`);
    }

    zeroHalfFailure(fcId, owner, shortfall, mode) {
      return {
        contract_id: fcId, owner_player: owner, shortfall,
        transferred_qty: 0, transferred_legs: 0, mode,
        rule: "失败合同不转移半份资源：整约/整批原子失败，任何一条腿都不交割；"
          + "托管模式下已缴存部分在释放前全额原路退回",
      };
    }

    ringNet(ringDef, minring, runId, when, roundNo) {
      const legs = ringLegs(minring);
      const [netLegs, netSummary] = netPositionLegs(legs);
      const invCheck = verifyMinimalRingInventory(this.ledger, minring);
      let feasible = true, shortage = null;
      try { this.ledger.assertBatchFeasible(netLegs); }
      catch (exc) { feasible = false; shortage = this.classifyRingShortage(minring, exc); }

      const report = {
        ring_run_id: runId, ring_id: ringDef.id, mode: "net", cycle: minring.cycle,
        round: roundNo, public_time: when, inventory_check: invCheck,
        netting: { net_legs: netLegs, by_asset: netSummary },
        delivered: [], deposits: [], refunds: [], reclaims: [], rollbacks: [], failed_contracts: [],
      };

      if (!feasible) {
        const fcId = shortage ? shortage.contract_id : minring.cycle[0];
        const owner = shortage ? shortage.owner : "SYSTEM";
        const shortfall = shortage ? shortage.shortfall : null;
        this.addRecord("ring_failed", owner, when,
          `同时净额交割拒绝环 ${ringDef.id}：${shortfall ? shortfall.asset : ""} `
          + `净头寸缺货（需 ${shortfall ? shortfall.required : ""}，仅有 ${shortfall ? shortfall.available : ""}），整环原子失败、零交割`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId, failed_contract_id: fcId,
            shortfall, mode: "net" });
        if (shortfall) {
          const breachRec = this.addRecord("breach", owner, when,
            `违约归入第 ${roundNo} 轮：净额清算环 ${ringDef.id} 中 `
            + `${this.playerName(owner)} 缺 ${this.assetName(shortfall.asset)}`
            + `（需 ${shortfall.required}，仅有 ${shortfall.available}）`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: fcId,
              breach_of: fcId, reason: "ring_shortage", shortfall, failed_contract_transferred: 0 });
          this.breaches.push(breachRec);
        }
        report.status = "rejected_shortage";
        report.failed_contracts = [this.zeroHalfFailure(fcId, owner, shortfall, "net")];
        report.breach_ids = this.breaches.filter((b) => b.ring_run_id === runId).map((b) => b.id);
        this.reports[runId] = report;
        return report;
      }

      for (const leg of netLegs) {
        this.ledger.transfer(leg.from, leg.to, leg.asset, leg.qty);
        const rec = this.addRecord("delivery", leg.from, when,
          `[同时净额交割] ${this.playerName(leg.from)} 净交割 `
          + `${this.assetName(leg.asset)}×${leg.qty} → ${this.playerName(leg.to)}`
          + `（毛环已净额抵消，归属 ${leg.contract_id}）`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId,
            contract_id: leg.contract_id, leg_id: leg.leg_id || null,
            asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
            from_player: leg.from, to_player: leg.to, status: "delivered",
            settlement_mode: "net_settlement", netted: true });
        report.delivered.push(this.ringLine(rec, leg, ringDef.id, runId));
      }
      report.status = "settled_net";
      report.breach_ids = [];
      this.reports[runId] = report;
      return report;
    }

    ringEscrow(ringDef, minring, runId, when, roundNo) {
      const legs = ringLegs(minring);
      const [netLegs, netSummary] = netPositionLegs(legs);
      const invCheck = verifyMinimalRingInventory(this.ledger, minring);
      const escrowAcct = `ESCROW_RUN_${String(this.ringRunCount).padStart(2, "0")}`;
      this.accountNames[escrowAcct] = `环批次 ${runId} 托管账户`;

      const report = {
        ring_run_id: runId, ring_id: ringDef.id, mode: "escrow", cycle: minring.cycle,
        round: roundNo, public_time: when, inventory_check: invCheck,
        escrow_account: escrowAcct,
        netting: { net_legs: netLegs, by_asset: netSummary },
        delivered: [], deposits: [], refunds: [], reclaims: [], rollbacks: [], failed_contracts: [],
      };

      const deposits = [];
      let failureExc = null;
      const cycleOrder = {};
      minring.cycle.forEach((cid, i) => { cycleOrder[cid] = i; });
      const depositOrder = netLegs.slice().sort((a, b) =>
        ((cycleOrder[a.contract_id] == null ? 99 : cycleOrder[a.contract_id])
          - (cycleOrder[b.contract_id] == null ? 99 : cycleOrder[b.contract_id]))
        || a.asset.localeCompare(b.asset) || a.from.localeCompare(b.from));

      for (const leg of depositOrder) {
        try {
          this.ledger.transfer(leg.from, escrowAcct, leg.asset, leg.qty);
        } catch (exc) { failureExc = exc; break; }
        const rec = this.addRecord("escrow_deposit", leg.from, when,
          `[托管缴存] ${this.playerName(leg.from)} 将净额 `
          + `${this.assetName(leg.asset)}×${leg.qty} 存入 ${escrowAcct}`
          + `（环批次 ${runId}；释放前失败即原路退回）`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId,
            contract_id: leg.contract_id, leg_id: leg.leg_id || null,
            asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
            from_player: leg.from, to_player: escrowAcct, escrow: escrowAcct,
            policy_id: "ring_escrow", revocable: true, status: "deposited" });
        report.deposits.push({ record_id: rec.id, contract_id: leg.contract_id,
          asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
          depositor: leg.from, escrow: escrowAcct });
        deposits.push({ leg, record_id: rec.id });
      }

      if (failureExc) {
        const shortage = this.classifyRingShortage(minring, failureExc);
        const fcId = shortage ? shortage.contract_id : minring.cycle[0];
        const owner = shortage ? shortage.owner : "SYSTEM";
        const shortfall = shortage ? shortage.shortfall : null;

        for (const dep of deposits.slice().reverse()) {
          const leg = dep.leg;
          this.ledger.transfer(escrowAcct, leg.from, leg.asset, leg.qty);
          const rrec = this.addRecord("escrow_refund", leg.from, when,
            `[托管退回] 环批次 ${runId} 释放前失败，`
            + `${this.assetName(leg.asset)}×${leg.qty} 从 ${escrowAcct} `
            + `原路退回 ${this.playerName(leg.from)}`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: leg.contract_id,
              asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
              from_player: escrowAcct, to_player: leg.from, original_owner: leg.from,
              escrow: escrowAcct, reverses_record_id: dep.record_id, status: "refunded" });
          const rcl = this.addReclaim(when, {
            asset: leg.asset, qty: leg.qty, original_owner: leg.from, current_holder: leg.from,
            reason: "托管环释放前失败：已缴存资源必须原主收回",
            related_record_id: rrec.id, source: "escrow_ring_refund",
          });
          report.refunds.push({ record_id: rrec.id, reverses_record_id: dep.record_id,
            asset: leg.asset, qty: parseInt(leg.qty, 10), return_to: leg.from, reclaim_id: rcl.id });
          report.reclaims.push(rcl.id);
        }

        this.addRecord("ring_failed", owner, when,
          `托管交割环 ${ringDef.id} 在缴存阶段失败：${shortfall ? shortfall.asset : ""} `
          + `缺货，释放未开始；已缴存 ${deposits.length} 笔全部原路退回，失败合同零转移`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId, failed_contract_id: fcId,
            shortfall, mode: "escrow" });
        if (shortfall) {
          const breachRec = this.addRecord("breach", owner, when,
            `违约归入第 ${roundNo} 轮：托管环 ${ringDef.id} 中 `
            + `${this.playerName(owner)} 缺 ${this.assetName(shortfall.asset)}`
            + `（需 ${shortfall.required}，仅有 ${shortfall.available}）`,
            roundNo, { ring_id: ringDef.id, ring_run_id: runId, contract_id: fcId,
              breach_of: fcId, reason: "ring_shortage", shortfall, failed_contract_transferred: 0 });
          this.breaches.push(breachRec);
        }
        report.status = "rejected_escrow_refunded";
        report.failed_contracts = [this.zeroHalfFailure(fcId, owner, shortfall, "escrow")];
        report.breach_ids = this.breaches.filter((b) => b.ring_run_id === runId).map((b) => b.id);
        report.escrow_balance_after = deepCopy(this.ledger.balances[escrowAcct] || {});
        this.reports[runId] = report;
        return report;
      }

      for (const dep of deposits) {
        const leg = dep.leg;
        const releaseLeg = { ...leg, from: escrowAcct, to: leg.to };
        this.ledger.transfer(escrowAcct, leg.to, leg.asset, leg.qty);
        const rec = this.addRecord("delivery", "SYSTEM", when,
          `[托管交割·释放] ${escrowAcct} 向 ${this.playerName(leg.to)} `
          + `释放 ${this.assetName(leg.asset)}×${leg.qty}`
          + `（缴存 ${dep.record_id} 对应净额腿）`,
          roundNo, { ring_id: ringDef.id, ring_run_id: runId,
            contract_id: leg.contract_id, leg_id: leg.leg_id || null,
            asset: leg.asset, asset_name: this.assetName(leg.asset), qty: parseInt(leg.qty, 10),
            from_player: escrowAcct, to_player: leg.to, status: "delivered",
            settlement_mode: "escrow_release", netted: true });
        report.delivered.push(this.ringLine(rec, releaseLeg, ringDef.id, runId));
      }
      report.status = "settled_escrow";
      report.breach_ids = [];
      report.escrow_balance_after = deepCopy(this.ledger.balances[escrowAcct] || {});
      this.reports[runId] = report;
      return report;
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
        const kind = action.action;
        if (kind === "sign") this.sign(action.treaty, action.player, action.time);
        else if (kind === "extension_consent") this.grantExtension(action.treaty, action.player, action.time);
        else if (kind === "stage_deposit") this.stageDeposit(action.treaty, action.time, action.player);
        else if (kind === "terminate_notice") {
          this.deliverTerminationNotice(action.treaty, action.by, action.time, action.reason);
        } else if (kind === "settle") this.settle(action.settlement, action.time);
        else if (kind === "pledge_collateral") this.pledgeCollateral(action.collateral, action.time);
        else if (kind === "withdraw_collateral") this.withdrawCollateral(action.collateral, action.time, action.settlement_id);
        else if (kind === "run_ring") {
          this.runRing(action.ring, action.mode || "simultaneous", action.time,
            action.round == null ? 1 : action.round, !!action.bridge);
        }
        else if (kind === "wait") { /* noop */ }
        else throw new Error(`未知脚本动作：${kind}`);
      }
      return this;
    }

    result() {
      return {
        key: this.spec.key, title: this.spec.title, input_hash: this.input_hash,
        policy_id: this.policyId, policy: this.policy,
        balances: this.ledger.balances, records: this.records, breaches: this.breaches,
        notices: this.notices, settlements: Object.values(this.settlementState),
        reports: Object.values(this.reports), reclaims: this.reclaims,
        treaty_state: this.treatyState, session_terminated_at: this.sessionTerminatedAt, seq: this.seq,
        credentials: this.records.filter((r) => r.kind === "exit_credential"),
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
          reclaim_seq: this._reclaimSeq, credential_seq: this._credentialSeq,
          staged: this.staged, early_exits: this.earlyExits,
          account_names: this.accountNames, policy_id: this.policyId,
        },
      };
    }
  }

  function sessionFromEnvelope(envelope) {
    const state = envelope.state;
    const session = new Session(envelope.input_spec, state.policy_id || null);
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
    session._credentialSeq = state.credential_seq != null
      ? state.credential_seq
      : session.records.filter((r) => r.kind === "exit_credential").length;
    session.staged = state.staged || {};
    session.earlyExits = state.early_exits || {};
    if (state.account_names) Object.assign(session.accountNames, state.account_names);
    session.breaches = session.records.filter((r) => r.kind === "breach");
    return session;
  }

  function runSpec(spec, policy) { return new Session(spec, policy).runScript(); }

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
        treaty_id: r.treaty_id == null ? null : r.treaty_id,
        settlement_id: r.settlement_id == null ? null : r.settlement_id,
        ring_run_id: r.ring_run_id == null ? null : r.ring_run_id,
        contract_id: r.contract_id == null ? null : r.contract_id,
        status: r.status == null ? null : r.status, asset: r.asset == null ? null : r.asset,
        qty: r.qty == null ? null : r.qty,
        from_player: r.from_player == null ? null : r.from_player,
        to_player: r.to_player == null ? null : r.to_player,
        resolved_settlement: r.resolved_settlement == null ? null : r.resolved_settlement,
        affected_settlement: r.affected_settlement == null ? null : r.affected_settlement,
        failed_contract_transferred: r.failed_contract_transferred == null ? null : r.failed_contract_transferred,
        reverses_record_id: r.reverses_record_id == null ? null : r.reverses_record_id,
        policy_id: r.policy_id == null ? null : r.policy_id,
        effective_at: r.effective_at == null ? null : r.effective_at,
        effective_basis: r.effective_basis == null ? null : r.effective_basis,
        procedure: r.procedure == null ? null : r.procedure,
        credential_id: r.credential_id == null ? null : r.credential_id,
        visibility: r.visibility == null ? null : r.visibility,
        visible_to: r.visible_to == null ? null : r.visible_to,
        consent_player: r.consent_player == null ? null : r.consent_player,
        extension_of: r.extension_of == null ? null : r.extension_of,
        escrow: r.escrow == null ? null : r.escrow,
        revocable: r.revocable == null ? null : r.revocable,
        reason: r.reason == null ? null : r.reason,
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
        escrow_account: rp.escrow_account || null,
        deposit_count: (rp.deposits || []).length,
        refund_count: (rp.refunds || []).length,
        net_legs: ((rp.netting || {}).net_legs || []).length,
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

  const MONETARY_KINDS = new Set([
    "pledge", "withdraw_collateral", "delivery", "reversal",
    "bridge_funding", "bridge_repay", "escrow_deposit", "escrow_refund",
  ]);

  function replayRecords(spec, records) {
    const ledger = new Ledger(deepCopy(spec.initial_inventory || {}));
    for (const acct of spec.accounts || []) ledger.balances[acct.id] = ledger.balances[acct.id] || {};
    const errors = [];
    let applied = 0;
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
          applied += group.length;
        } catch (e) { errors.push({ record_id: group[0].id, kind: "atomic_batch", error: e.message }); }
        i = j; continue;
      }
      if (MONETARY_KINDS.has(rec.kind)) {
        try {
          if (rec.kind === "pledge") ledger.transfer(rec.original_owner, rec.escrow, rec.asset, rec.qty);
          else if (rec.kind === "withdraw_collateral") ledger.transfer(rec.escrow, rec.original_owner, rec.asset, rec.qty);
          else ledger.transfer(rec.from_player, rec.to_player, rec.asset, rec.qty);
          applied += 1;
        } catch (e) { errors.push({ record_id: rec.id, kind: rec.kind, error: e.message }); }
      }
      i++;
    }
    return { ok: !errors.length, applied_monetary_records: applied, errors,
      balances: ledger.balances, non_negative: ledger.allNonNegative() };
  }

  function balanceDiff(a, b) {
    const diffs = [];
    const owners = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const owner of [...owners].sort()) {
      const assets = new Set([...Object.keys(a[owner] || {}), ...Object.keys(b[owner] || {})]);
      for (const asset of [...assets].sort()) {
        const x = (a[owner] && a[owner][asset]) || 0;
        const y = (b[owner] && b[owner][asset]) || 0;
        if (x !== y) diffs.push({ owner, asset, recomputed: x, measured: y });
      }
    }
    return diffs;
  }

  function auditRecords(spec, records, reportedBalances) {
    const replay = replayRecords(spec, records);
    const balanceMatch = deepEqual(replay.balances, reportedBalances);
    const conservation = {};
    const before = spec.initial_inventory || {};
    const after = replay.balances;
    const assets = new Set();
    for (const accts of [...Object.values(before), ...Object.values(after)]) {
      for (const a of Object.keys(accts)) assets.add(a);
    }
    for (const asset of [...assets].sort()) {
      const totalBefore = Object.values(before).reduce((s, accts) => s + ((accts[asset] || 0)), 0);
      const totalAfter = Object.values(after).reduce((s, accts) => s + ((accts[asset] || 0)), 0);
      conservation[asset] = { before: totalBefore, after: totalAfter, conserved: totalBefore === totalAfter };
    }
    return {
      replay_ok: replay.ok,
      replay_errors: replay.errors,
      non_negative: replay.non_negative,
      balance_match_measured: balanceMatch,
      balance_diff: balanceDiff(replay.balances, reportedBalances),
      conservation,
      all_conserved: Object.values(conservation).every((c) => c.conserved),
    };
  }

  function verifyTwoPlayer(spec, result) {
    const checks = [];
    const mismatches = [];
    const push = (name, ok, detail) => {
      checks.push({ check: name, pass: !!ok, detail: String(detail) });
      if (!ok) mismatches.push({ check: name, detail: String(detail) });
    };
    const records = result.records;
    const specSids = new Set((spec.settlements || []).map((s) => s.id));
    const expAfter = buildTwoPlayerExpectation(spec);

    const deliveries = records.filter((r) => r.kind === "delivery" && r.settlement_id && specSids.has(r.settlement_id));
    push("delivery_line_count", deliveries.length === expAfter.delivery_lines.length,
      `实测 ${deliveries.length} 条，复算 ${expAfter.delivery_lines.length} 条`);
    const actKeys = deliveries.map((r) =>
      `${r.settlement_id}|${r.treaty_id}|${r.leg_id || null}|${r.asset}|${r.qty}|${r.from_player}->${r.to_player}|${r.public_time}`).sort();
    const expKeys = expAfter.delivery_lines.map((l) =>
      `${l.settlement_id}|${l.treaty_id}|${l.leg_id || null}|${l.asset}|${l.qty}|${l.from_player}->${l.to_player}|${l.public_time}`).sort();
    push("delivery_lines_match", JSON.stringify(actKeys) === JSON.stringify(expKeys), "交割行与独立推演一致");
    const ownerBad = deliveries.filter((r) => r.owner_player !== r.from_player).map((r) => r.id);
    push("record_owner_is_deliverer", !ownerBad.length, `所属玩家标注错误：${ownerBad.join(",") || "无"}`);
    const settleTimeOf = (sid) => {
      const s = (spec.settlements || []).find((x) => x.id === sid);
      return s ? s.settle_time : null;
    };
    const timeBad = deliveries.filter((r) => r.public_time !== settleTimeOf(r.settlement_id)).map((r) => r.id);
    push("record_public_time_is_settlement_time", !timeBad.length, `公开时点错误：${timeBad.join(",") || "无"}`);

    const termRecs = records.filter((r) => r.kind === "termination");
    const actTerm = [...new Set(termRecs.map((r) => r.affected_settlement))].sort();
    const expTerm = expAfter.settlements.filter((e) => e.status === "termination_settlement").map((e) => e.settlement_id).sort();
    push("termination_affected_settlement", JSON.stringify(actTerm) === JSON.stringify(expTerm),
      `解约影响 实测=${actTerm.join(",")} 复算=${expTerm.join(",")}`);
    for (const r of termRecs) {
      push(`termination_zero_transfer:${r.id}`, r.transferred_qty === 0,
        `解约记录 ${r.id} 转移量=${r.transferred_qty}`);
    }

    const playerIds = new Set((spec.players || []).map((p) => p.id));
    const actualPlayerBalances = Object.fromEntries(Object.entries(result.balances || {}).filter(([k]) => playerIds.has(k)));
    const expectedPlayerBalances = Object.fromEntries(Object.entries(expAfter.final_balances).filter(([k]) => playerIds.has(k)));
    push("final_balances_match", deepEqual(actualPlayerBalances, expectedPlayerBalances),
      `复算玩家终态=${JSON.stringify(expectedPlayerBalances)} 实测=${JSON.stringify(actualPlayerBalances)}`);
    const extraAccounts = Object.fromEntries(Object.entries(result.balances || {}).filter(([k]) => !playerIds.has(k)));
    const escrowZero = Object.values(extraAccounts).every((acct) => Object.values(acct).every((q) => parseInt(q, 10) === 0));
    push("runtime_escrow_accounts_zero", escrowZero,
      `运行时非玩家账户终态=${JSON.stringify(extraAccounts)}`);

    const audit = auditRecords(spec, records, result.balances);
    push("record_replay_no_negative", audit.replay_ok && audit.non_negative, `重放错误=${JSON.stringify(audit.replay_errors)}`);
    push("record_replay_balance_match", audit.balance_match_measured, `差异=${JSON.stringify(audit.balance_diff)}`);
    push("asset_conservation", audit.all_conserved, JSON.stringify(audit.conservation));
    return {
      ok: mismatches.length === 0, mismatches, checks,
      independent_expectation: {
        terminated_at: expAfter.terminated_at,
        notice_targets: expAfter.notices.map((n) => [n.by, n.time, n.target]),
        settlements: expAfter.settlements.map((e) => ({ id: e.settlement_id, status: e.status,
          delivery_count: e.deliveries.length, termination_by: e.termination_by })),
        final_balances: expAfter.final_balances,
      },
      record_audit: audit,
    };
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
    const audit = auditRecords(spec, result.records, result.balances);
    const ringInventory = [];
    for (const rp of result.reports || []) {
      if (["simultaneous", "split_return", "net", "escrow"].includes(rp.mode) && rp.inventory_check) {
        ringInventory.push({
          ring_run_id: rp.ring_run_id, mode: rp.mode, status: rp.status,
          inventory_passed: rp.inventory_check.passed,
          negative_steps: rp.inventory_check.negative_steps,
        });
      }
    }
    const checks = [
      { check: "record_replay_no_negative", pass: audit.replay_ok && audit.non_negative,
        detail: JSON.stringify(audit.replay_errors) },
      { check: "record_replay_balance_match", pass: audit.balance_match_measured,
        detail: JSON.stringify(audit.balance_diff) },
      { check: "asset_conservation", pass: audit.all_conserved, detail: JSON.stringify(audit.conservation) },
    ];
    return {
      scenario_key: spec.key, record_audit: audit, ring_inventory: ringInventory,
      ok: audit.replay_ok && audit.balance_match_measured && audit.all_conserved, checks,
    };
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

  // -------------------------------------------------------------- //
  // 政策实验室证据合同（与 negotreaty/policy_lab.py 逐字段镜像）
  // -------------------------------------------------------------- //

  const LAB_S1_SETTLE_TIME = "2026-12-04T09:40:00+08:00";
  const LAB_S3_SETTLE_TIME = "2026-12-04T14:10:00+08:00";
  const LAB_RENEDGE_TIME = "2026-12-04T13:55:00+08:00";

  const JUDGMENT_RULES = [
    {
      id: "classify_procedure_from_party_view",
      rule: "离席方重开本人交易记录：若可见 escrow_refund 且接收方为本人，"
        + "或可见 exit_credential.procedure=staged_escrow_refund，判定为 P2 "
        + "阶段托管即时退回；否则若可见 termination.effective_basis="
        + "adjacent_settlement_cutoff_rule，判定为 P1 一次确认再结算；否则 unknown。",
      dual_evidence: "可见凭据文字 + 台账实际退还筹码必须一致，二者冲突时以实际退还为准并标记。",
    },
    {
      id: "effective_point_acceptance",
      rule: "同一延长反悔固定局：P1 的 TE2 termination.effective_at 必须等于 S3 结算时点 "
        + `${LAB_S3_SETTLE_TIME.slice(11, 16)}（顺延相邻期限）；P2 必须等于反悔通知送达时点 `
        + `${LAB_RENEDGE_TIME.slice(11, 16)}（托管即时退回），相差 75 分钟。`,
    },
    {
      id: "failed_contract_zero_half",
      rule: "任何失败合同 failed_contracts[].transferred_qty=0 且 transferred_legs=0；"
        + "环形缺货用例 RC2（C 布匹需 2 仅有 1）不得有任何半份资源转移；"
        + "托管模式已缴存部分必须在释放前全额原路退回。",
    },
    {
      id: "credential_asymmetric_visibility",
      rule: "每次退场出具 1 份 public 凭据（visible_to=[A,B]）与 2 份 private 回执"
        + "（visible_to 仅本人）；A 的视图含 PRV-A 但 PRV-B 仅以锁定占位出现，反之亦然。",
    },
    {
      id: "same_input_same_anchor_sequence",
      rule: "P1/P2 两次运行使用同一份 spec（同一 input_hash），且 REC-0001 至通知前的"
        + "记录序列（S1 交割、两次延长同意）完全相同；分叉只发生在 stage_deposit 之后。",
    },
  ];

  // 仅用于复现 Python f-string 里 dict/list/bool 的 repr 文案（check detail）。
  function pyRepr(value) {
    if (typeof value === "string") return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    if (typeof value === "boolean") return value ? "True" : "False";
    if (value === null || value === undefined) return "None";
    if (typeof value === "number") return String(value);
    if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
    if (typeof value === "object") {
      return `{${Object.entries(value).map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ")}}`;
    }
    return String(value);
  }

  function labMoneyBrief(rec) {
    return {
      record_id: rec.id, asset: rec.asset || null, asset_name: rec.asset_name || null,
      qty: parseInt(rec.qty, 10), from_player: rec.from_player || null,
      to_player: rec.to_player || null, at: rec.public_time,
      reverses_record_id: rec.reverses_record_id || null,
    };
  }

  function labNonzeroBalances(balances) {
    const out = {};
    for (const [owner, accts] of Object.entries(balances)) {
      const kept = {};
      let any = false;
      for (const [asset, qty] of Object.entries(accts)) {
        if (parseInt(qty, 10) !== 0) { kept[asset] = parseInt(qty, 10); any = true; }
      }
      if (any) out[owner] = kept;
    }
    return out;
  }

  function labExtensionSection(profileId) {
    const spec = buildExtensionRenedgeSpec();
    const session = new Session(deepCopy(spec), profileId).runScript();
    const result = session.result();
    const records = result.records;

    const te2Terms = records.filter((r) => r.kind === "termination" && r.treaty_id === "TE2");
    const term = te2Terms[te2Terms.length - 1];
    const te2Notices = records.filter((r) => r.kind === "termination_notice" && r.treaty_id === "TE2");
    const noticeRec = te2Notices[te2Notices.length - 1];
    const deposits = records.filter((r) => r.kind === "escrow_deposit").map(labMoneyBrief);
    const refunds = records.filter((r) => r.kind === "escrow_refund").map(labMoneyBrief);
    const deferred = records.filter((r) => r.kind === "stage_deferred")
      .map((r) => ({ record_id: r.id, at: r.public_time, title: r.title }));
    const credentials = records.filter((r) => r.kind === "exit_credential").map((r) => ({
      record_id: r.id, credential_id: r.credential_id || null, visibility: r.visibility,
      visible_to: [...(r.visible_to || [])], credential_scope: r.credential_scope || null,
      procedure: r.procedure || null, effective_at: r.effective_at || null, title: r.title,
    }));
    const counts = {};
    for (const r of records) counts[r.kind] = (counts[r.kind] || 0) + 1;
    const recordKindCounts = Object.fromEntries(Object.entries(counts).sort());

    const audit = auditRecords(spec, records, result.balances);
    const recompute = verifyResult(spec, result);
    const party = {
      A: session.classifyTerminationProcedure("A"),
      B: session.classifyTerminationProcedure("B"),
    };

    return {
      profile_id: profileId,
      profile_label: POLICY_PROFILES[profileId].label,
      input_hash: result.input_hash,
      record_count: records.length,
      record_kind_counts: recordKindCounts,
      notice_record_id: noticeRec.id,
      notice_time: noticeRec.public_time,
      termination_record_id: term.id,
      effective_at: term.effective_at || null,
      effective_basis: term.effective_basis || null,
      procedure: term.procedure || null,
      transferred_qty: term.transferred_qty == null ? null : term.transferred_qty,
      stage_deferred: deferred,
      deposits,
      refunds,
      credentials,
      reclaims: result.reclaims.map((r) => ({
        id: r.id, asset: r.asset, qty: r.qty, original_owner: r.original_owner,
        source: r.source, related_record_id: r.related_record_id || null,
      })),
      player_balances: {
        A: deepCopy(result.balances.A || {}),
        B: deepCopy(result.balances.B || {}),
      },
      escrow_balances: Object.fromEntries(Object.entries(result.balances || {})
        .filter(([k]) => k !== "A" && k !== "B")
        .map(([k, v]) => [k, deepCopy(v)])),
      party_classification: party,
      audit_ok: audit.replay_ok && audit.non_negative
        && audit.balance_match_measured && audit.all_conserved,
      audit: {
        replay_ok: audit.replay_ok,
        non_negative: audit.non_negative,
        balance_match_measured: audit.balance_match_measured,
        all_conserved: audit.all_conserved,
        replay_errors: audit.replay_errors,
        balance_diff: audit.balance_diff,
      },
      independent_recompute_ok: recompute.ok,
    };
  }

  function labAnchorEvidence(session) {
    const records = session.records;
    const ids = (predicate) => records.filter(predicate).map((r) => r.id);
    return [
      {
        key: "s1_settle", label: "S1 原约结算（两种规程共享的已完成履约）", time: LAB_S1_SETTLE_TIME,
        record_ids: ids((r) => r.kind === "delivery" && r.settlement_id === "S1"),
      },
      {
        key: "consent_a", label: "甲方 13:40 同意延长 TE2", time: "2026-12-04T13:40:00+08:00",
        record_ids: ids((r) => r.kind === "extension_consent" && r.treaty_id === "TE2"
          && r.consent_player === "A"),
      },
      {
        key: "consent_b", label: "乙方 13:45 同意延长 TE2", time: "2026-12-04T13:45:00+08:00",
        record_ids: ids((r) => r.kind === "extension_consent" && r.treaty_id === "TE2"
          && r.consent_player === "B"),
      },
      {
        key: "stage_a", label: "甲方 13:50 阶段动作（P1=跳过 / P2=缴存丝绸×1）",
        time: "2026-12-04T13:50:00+08:00",
        record_ids: ids((r) => r.public_time === "2026-12-04T13:50:00+08:00"
          && r.treaty_id === "TE2"
          && (r.consent_player === "A" || r.owner_player === "A" || r.from_player === "A")
          && (r.kind === "stage_deferred" || r.kind === "escrow_deposit")),
      },
      {
        key: "stage_b", label: "乙方 13:51 阶段动作（P1=跳过 / P2=缴存筹码×1）",
        time: "2026-12-04T13:51:00+08:00",
        record_ids: ids((r) => r.public_time === "2026-12-04T13:51:00+08:00"
          && r.treaty_id === "TE2"
          && (r.consent_player === "B" || r.owner_player === "B" || r.from_player === "B")
          && (r.kind === "stage_deferred" || r.kind === "escrow_deposit")),
      },
      {
        key: "renedge_notice", label: "乙方 13:55 反悔并送达解约通知", time: LAB_RENEDGE_TIME,
        record_ids: ids((r) => r.kind === "termination_notice" && r.treaty_id === "TE2"),
      },
      {
        key: "effect_point", label: "解约生效点（P1=S3 的 14:10；P2=通知的 13:55）", time: null,
        record_ids: ids((r) => r.kind === "termination" && r.treaty_id === "TE2"),
        refund_record_ids: ids((r) => r.kind === "escrow_refund"),
      },
      {
        key: "s3_close", label: "S3 14:10 结算栏落点（P1 裁决生效 / P2 跳过关闭）", time: LAB_S3_SETTLE_TIME,
        record_ids: ids((r) => r.public_time === LAB_S3_SETTLE_TIME),
      },
    ];
  }

  function labRingMatrix() {
    const rows = [];
    for (const shortage of [false, true]) {
      const world = shortage ? "ring_partial_default" : "ring_cyclic_normal";
      for (const mode of ["simultaneous", "net", "escrow"]) {
        const spec = buildRingWorldSpec(shortage);
        const session = new Session(deepCopy(spec));
        session.pledgeCollateral("COL1", "2026-12-04T11:00:00+08:00");
        const report = session.runRing("R1", mode, "2026-12-04T11:05:00+08:00", 1);
        const audit = auditRecords(spec, session.records, session.ledger.balances);
        const failed = report.failed_contracts || [];
        rows.push({
          world, shortage, mode,
          status: report.status,
          delivered_count: (report.delivered || []).length,
          deposit_count: (report.deposits || []).length,
          refund_count: (report.refunds || []).length,
          rollback_count: (report.rollbacks || []).length,
          reclaim_count: (report.reclaims || []).length,
          failed_contracts: failed,
          zero_half_ok: failed.length
            ? failed.every((f) => f.transferred_qty === 0 && f.transferred_legs === 0)
            : true,
          failed_contract_ids: failed.map((f) => f.contract_id),
          player_balances: {
            A: deepCopy(session.ledger.balances.A || {}),
            B: deepCopy(session.ledger.balances.B || {}),
            C: deepCopy(session.ledger.balances.C || {}),
            D: deepCopy(session.ledger.balances.D || {}),
          },
          escrow_account: report.escrow_account || null,
          escrow_balance_after: report.escrow_balance_after == null ? null : deepCopy(report.escrow_balance_after),
          inventory_passed: report.inventory_check ? report.inventory_check.passed : null,
          audit_ok: audit.replay_ok && audit.non_negative
            && audit.balance_match_measured && audit.all_conserved,
        });
      }
    }
    return rows;
  }

  function labBuildChecks(ext, ringRows) {
    const p1 = ext.P1;
    const p2 = ext.P2;
    const checks = [];
    const add = (name, ok, detail) => checks.push({ check: name, pass: !!ok, detail: String(detail) });

    add("same_input_hash_p1_p2", p1.input_hash === p2.input_hash,
      `P1=${p1.input_hash.slice(0, 26)}… P2=${p2.input_hash.slice(0, 26)}…`);
    add("p1_effective_at_s3_1410",
      p1.effective_at === LAB_S3_SETTLE_TIME
      && p1.effective_basis === "adjacent_settlement_cutoff_rule",
      `effective_at=${p1.effective_at} basis=${p1.effective_basis}`);
    add("p2_effective_at_notice_1355",
      p2.effective_at === LAB_RENEDGE_TIME
      && p2.effective_basis === "escrow_refund_immediate",
      `effective_at=${p2.effective_at} basis=${p2.effective_basis}`);
    const p2ReturnedA = p2.party_classification.A.returned_chips;
    const p2ReturnedB = p2.party_classification.B.returned_chips;
    add("p2_actual_refunds_silk1_chip1",
      p2ReturnedA.silk === 1 && p2ReturnedB.chip === 1 && p2.refunds.length === 2,
      `A returned=${pyRepr(p2ReturnedA)}；B returned=${pyRepr(p2ReturnedB)}；refund_records=${p2.refunds.length}`);
    add("p1_no_refund_before_settlement",
      p1.refunds.length === 0 && p1.deposits.length === 0 && p1.stage_deferred.length === 2,
      `refunds=${p1.refunds.length} deposits=${p1.deposits.length} deferred=${p1.stage_deferred.length}`);
    add("both_profiles_audit_and_recompute",
      p1.audit_ok && p2.audit_ok && p1.independent_recompute_ok && p2.independent_recompute_ok,
      `P1 audit=${pyRepr(p1.audit_ok)} recompute=${pyRepr(p1.independent_recompute_ok)}；`
      + `P2 audit=${pyRepr(p2.audit_ok)} recompute=${pyRepr(p2.independent_recompute_ok)}`);
    add("classifier_p1_adjacent_for_both_parties",
      p1.party_classification.A.procedure === P1_PROFILE
      && p1.party_classification.B.procedure === P1_PROFILE,
      `A=${p1.party_classification.A.procedure} B=${p1.party_classification.B.procedure}`);
    add("classifier_p2_escrow_for_both_parties",
      p2.party_classification.A.procedure === P2_PROFILE
      && p2.party_classification.B.procedure === P2_PROFILE,
      `A=${p2.party_classification.A.procedure} B=${p2.party_classification.B.procedure}`);
    for (const pid of ["A", "B"]) {
      const p1View = p1.party_classification[pid];
      const p2View = p2.party_classification[pid];
      add(`credential_visibility_${pid}`,
        p1.credentials.filter((c) => c.visibility === "public").length === 1
        && p1.credentials.filter((c) => c.visibility === "private"
          && JSON.stringify(c.visible_to) === JSON.stringify([pid])).length === 1
        && p2View.locked_credentials.length === 1
        && p1View.locked_credentials.length === 1,
        `${pid} 私有回执可见、对方私有回执被锁定：`
        + `P2 locked=${pyRepr(p2View.locked_credentials.map((c) => c.credential_id))}`);
    }

    for (const row of ringRows) {
      add(`ring_audit_${row.world}_${row.mode}`, row.audit_ok,
        `status=${row.status} delivered=${row.delivered_count} deposits=${row.deposit_count} refunds=${row.refund_count}`);
    }
    const shortageRows = ringRows.filter((r) => r.shortage);
    add("ring_shortage_all_modes_zero_half",
      shortageRows.every((r) => r.zero_half_ok && r.failed_contract_ids.includes("RC2")),
      shortageRows.map((r) => `${r.mode}:${r.status}:${pyRepr(r.failed_contract_ids)}`).join("; "));
    const normal = ringRows.filter((r) => !r.shortage);
    const finals = normal.map((r) => labNonzeroBalances(r.player_balances));
    add("ring_normal_three_implementations_same_final_balances",
      JSON.stringify(finals[0]) === JSON.stringify(finals[1]) && JSON.stringify(finals[1]) === JSON.stringify(finals[2]),
      `sim=${pyRepr(finals[0])} net=${pyRepr(finals[1])} escrow=${pyRepr(finals[2])}（已归一化零值键）`);
    const escNormal = normal.find((r) => r.mode === "escrow");
    add("ring_escrow_normal_account_emptied",
      escNormal.escrow_balance_after === {}
      || Object.values(escNormal.escrow_balance_after || {}).every((q) => parseInt(q, 10) === 0),
      `escrow_balance_after=${pyRepr(escNormal.escrow_balance_after)}`);
    const shortEsc = shortageRows.find((r) => r.mode === "escrow");
    add("ring_shortage_escrow_refunds_collected_deposits",
      shortEsc.status === "rejected_escrow_refunded" && shortEsc.refund_count >= 1 && shortEsc.zero_half_ok,
      `status=${shortEsc.status} deposits=${shortEsc.deposit_count} refunds=${shortEsc.refund_count}`);
    return checks;
  }

  function labRuleChoice(ringRows, checks) {
    const by = {};
    for (const r of ringRows) by[`${r.world}|${r.mode}`] = r;
    const nSim = by["ring_cyclic_normal|simultaneous"];
    const nNet = by["ring_cyclic_normal|net"];
    const nEsc = by["ring_cyclic_normal|escrow"];
    const sSim = by["ring_partial_default|simultaneous"];
    const sNet = by["ring_partial_default|net"];
    const sEsc = by["ring_partial_default|escrow"];

    return {
      executable_switch: {
        python_api: "Session(spec, policy='confirm_net_adjacent'|'staged_escrow_refund').run_script()",
        cli: "python3 -m negotreaty scenario two_player_extension_renedge --policy <profile>",
        http: "GET /api/policy-lab；POST 由 Web 引擎以 policy 参数运行（app.js 政策分段）",
        web: "虚拟桌面「政策实验室」面板 P1/P2 分段切换；局面操作面板同样按画像执行",
        profiles: [P1_PROFILE, P2_PROFILE].map((pid) => ({
          id: pid, label: POLICY_PROFILES[pid].label,
          termination: POLICY_PROFILES[pid].termination, staging: POLICY_PROFILES[pid].staging,
        })),
      },
      ring_cyclic_feasible: {
        choose: "net",
        implementation_label: "同时净额交割（net_settlement，3 条净腿）",
        measured_cost: {
          simultaneous: { records_deliveries: nSim.delivered_count, postings: nSim.delivered_count,
            custody_accounts: 0, status: nSim.status },
          net: { records_deliveries: nNet.delivered_count, postings: nNet.delivered_count,
            custody_accounts: 0, status: nNet.status },
          escrow: { deposit_postings: nEsc.deposit_count, release_postings: nEsc.delivered_count,
            total_postings: nEsc.deposit_count + nEsc.delivered_count,
            custody_accounts: [nEsc.escrow_account], status: nEsc.status },
        },
        reason: "环可行且净头寸非负时，净额交割把 6 条毛腿（含筹码 3 环全额抵消）"
          + "压缩为 3 条净腿，与 simultaneous/escrow 终态完全相同；"
          + "net 无托管占用、过账最少，作为循环条约的实测规则选择。",
      },
      ring_partial_default: {
        choose: "atomic_reject_or_escrow_refund",
        implementation_label: "批次前校验原子拒绝（net/simultaneous）；已缴存则托管释放前全额退回（escrow）",
        measured_cost: {
          simultaneous: { status: sSim.status, delivered: sSim.delivered_count,
            refunds: sSim.refund_count, failed_contracts: sSim.failed_contract_ids },
          net: { status: sNet.status, delivered: sNet.delivered_count,
            refunds: sNet.refund_count, failed_contracts: sNet.failed_contract_ids },
          escrow: { status: sEsc.status, deposits_collected: sEsc.deposit_count,
            refunds_returned: sEsc.refund_count, failed_contracts: sEsc.failed_contract_ids },
        },
        reason: "C 布匹需 2 仅有 1（RC2）：三种实现都保证 RC2 零转移半份；"
          + "net/simultaneous 在入账前按净头寸判定并原子拒绝、零移动代价最低；"
          + "escrow 先收净缴存，失败时把已收的 RC1 粮食×2 原路退回并登记 RCL，"
          + "适合“先保留可撤销交换”的政策叙事，资源退回与凭据更显式。",
      },
      two_player_extension_renedge: {
        choose: DEFAULT_COMPARISON_PROFILE,
        default_profile: DEFAULT_COMPARISON_PROFILE,
        p1_effective_at: "2026-12-04T14:10:00+08:00",
        p2_effective_at: "2026-12-04T13:55:00+08:00",
        effective_point_delay_minutes: 75,
        measured_reason: [
          "验收局面中 A 13:40 同意、B 13:45 同意延长，B 13:55 反悔；"
            + "P1 受 EC-EXT-02 相邻截止规则约束，生效点推迟到 S3 结算 14:10（延迟 75 分钟），"
            + "期间 TE2 交换未交割但也无资源锁定。",
          "P2 在通知送达 13:55 即生效，A 的丝绸×1 与 B 的筹码×1 经 escrow_refund "
            + "实际原路退回（RCL-001/RCL-002），并出具公共凭据与 A/B 私有回执；"
            + "A、B 离席后各自重开记录，仅凭可见文字与退还筹码即可判定规程。",
          "两套规程最终玩家余额完全相同（A 布0/丝1/粮2，B 粮0/筹1/布2），"
            + "差别在生效时点、资源锁定时长与信息公开时点，而非终态分配。",
        ],
        retained_comparison_basis: {
          key: "two_player_after",
          clause: "EC-2P-01",
          rule: "first_settlement_with_cutoff_at_or_after_notice",
          basis: "09:35 通知晚于 S1 截止 09:30，按相邻期限影响 S2（10:10）；"
            + "作为 P1 相邻裁决规程的留存对照局与默认桌面入口。",
        },
      },
      default_profile: DEFAULT_COMPARISON_PROFILE,
      profile_switch_note: "默认选 P2 用于“延长后一方反悔”的验收决策（即时生效+实际退回+分级凭据）；"
        + "P1 作为合规的一次确认再结算候选保留，legacy 画像保证七个既有局面语义不变。",
      all_checks_pass: checks.every((c) => c.pass),
    };
  }

  function buildPolicyLab() {
    const ext = {
      P1: labExtensionSection(P1_PROFILE),
      P2: labExtensionSection(P2_PROFILE),
    };
    const p1Session = new Session(buildExtensionRenedgeSpec(), P1_PROFILE).runScript();
    const p2Session = new Session(buildExtensionRenedgeSpec(), P2_PROFILE).runScript();
    const p1Anchors = labAnchorEvidence(p1Session);
    const p2Anchors = labAnchorEvidence(p2Session);
    const anchors = p1Anchors.map((a, i) => {
      const b = p2Anchors[i];
      const project = (x) => {
        const out = { record_ids: x.record_ids };
        if ("refund_record_ids" in x) out.refund_record_ids = x.refund_record_ids;
        return out;
      };
      return { key: a.key, label: a.label, time: a.time, P1: project(a), P2: project(b) };
    });
    const ringRows = labRingMatrix();
    const checks = labBuildChecks(ext, ringRows);
    const choice = labRuleChoice(ringRows, checks);
    return {
      schema: "negotreaty-policy-comparison/v1",
      fixture_key: EXT_RENEDGE_KEY,
      fixed_conditions: {
        players: ["A 甲方·林砚", "B 乙方·周珩"],
        initial_inventory: { A: { cloth: 2, silk: 1 }, B: { grain: 2, chip: 1 } },
        timeline: {
          S1_cutoff: "2026-12-04T09:30:00+08:00",
          S1_settle: LAB_S1_SETTLE_TIME,
          extension_consent_A: "2026-12-04T13:40:00+08:00",
          extension_consent_B: "2026-12-04T13:45:00+08:00",
          stage_deposit_A: "2026-12-04T13:50:00+08:00",
          stage_deposit_B: "2026-12-04T13:51:00+08:00",
          renedge_notice_B: LAB_RENEDGE_TIME,
          S3_cutoff: "2026-12-04T14:00:00+08:00",
          S3_settle: LAB_S3_SETTLE_TIME,
        },
        ring_shortage: { contract: "RC2", asset: "cloth", required: 2, available: 1 },
        input_provenance: "全部为 negotreaty/scenarios.py 内置固定构造器常量，无外部数据",
      },
      profiles: [P1_PROFILE, P2_PROFILE].map((pid) => ({
        id: pid, label: POLICY_PROFILES[pid].label,
        confirmation: POLICY_PROFILES[pid].confirmation,
        clearing: POLICY_PROFILES[pid].clearing,
        termination: POLICY_PROFILES[pid].termination,
        staging: POLICY_PROFILES[pid].staging,
        credentials: POLICY_PROFILES[pid].credentials,
        disclosure: POLICY_PROFILES[pid].disclosure,
        effective_point_rule: POLICY_PROFILES[pid].effective_point_rule,
      })),
      extension: { P1: ext.P1, P2: ext.P2, anchors },
      ring_matrix: ringRows,
      judgment_rules: JUDGMENT_RULES,
      rule_choice: choice,
      checks,
      ok: checks.every((c) => c.pass),
    };
  }

  return {
    version: "1.1.0",
    sha256Hex, canonicalJson, digest, deepEqual,
    Ledger, Session, runSpec, sessionFromEnvelope,
    POLICY_PROFILES, POLICY_LEGACY, POLICY_CONFIRM_NET, POLICY_STAGED_ESCROW,
    resolvePolicy, profileIds, netPositionLegs,
    buildCanonicalSpecs, buildTwoPlayerSpec, buildRingSpec,
    buildExtensionRenedgeSpec, buildRingWorldSpec, EXT_RENEDGE_KEY,
    buildPolicyLab, auditRecords, replayRecords,
    summarizeResult, verifyResult, verifyTwoPlayer, buildTwoPlayerExpectation,
    saveEnvelope, loadEnvelopeJson, verifyBinding,
    findMinimalRing, verifyMinimalRingInventory,
  };
});
