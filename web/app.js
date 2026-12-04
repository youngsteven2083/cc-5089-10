/* 协商条约 · 虚拟桌面交互层（零依赖，经典脚本，file:// 双击可用）
 * 依赖 web/engine.js 挂出的全局 NegoEngine（与 Python 权威引擎逐字段 parity）。
 */
(function () {
  "use strict";

  var E = window.NegoEngine || globalThis.NegoEngine;
  if (!E) {
    document.getElementById("desktop").innerHTML =
      '<p style="padding:40px;color:#fff;font-size:16px">engine.js 未能加载，请确认 web/engine.js 与 app.js 在同一目录。</p>';
    return;
  }

  /* ---------------- 常量与状态 ---------------- */

  var SPECS = E.buildCanonicalSpecs();

  var SCENARIOS = [
    { key: "two_player_after", group: "双人提前解约局（默认入口）", label: "双人局 · 截止后 09:35 通知 → 影响相邻 S2（头条局面）" },
    { key: "two_player_before", group: "双人提前解约局（默认入口）", label: "双人局 · 截止前 09:20 通知 → 影响本次 S1（对照）" },
    { key: "ring_simultaneous", group: "最小环清算实验室", label: "最小三环 · 多方同时清算（最小环无负库存核对）" },
    { key: "ring_split_collateral", group: "最小环清算实验室", label: "最小三环 · 拆约返还 + 第三方撤回抵押物" },
    { key: "ring_split_deadlock", group: "最小环清算实验室", label: "最小三环 · 拆约顺序无桥接 → 循环死锁对照" },
    { key: "ring_shortage_sim", group: "缺货压力测试", label: "环形交易一方缺货 · 同时清算整环拒绝（不转移半份）" },
    { key: "ring_shortage_split", group: "缺货压力测试", label: "环形交易一方缺货 · 拆约部分执行后全额回滚" }
  ];

  var GUIDE = {
    two_player_after: {
      cls: "info",
      html: "<strong>本局面看点：</strong>甲方 09:35 送达解约通知，晚于 S1 截止 09:30，" +
        "按条款 EC-2P-01「第一个截止不早于通知的结算」裁决，通知影响<strong>相邻的 S2（截止 10:00）</strong>。" +
        "S1 已真实交割布匹×2（A→B）与粮食×2（B→A），已完成交割不溯及；S2 按解约零交割。"
    },
    two_player_before: {
      cls: "warn",
      html: "<strong>本局面看点：</strong>通知 09:20 早于 S1 截止 09:30，裁决影响<strong>本次 S1</strong>：" +
        "T1 待履行交换条件取消、零交割；S2 因会话已在 S1 关闭而跳过。与「截止后」局面相邻对照，" +
        "可直接观察解约究竟影响哪次结算。"
    },
    ring_simultaneous: {
      cls: "ok",
      html: "<strong>本局面看点：</strong>依赖链 RC1←RC3←RC2←RC1 构成长度 3 的最小环。" +
        "多方同时清算把整环作为<strong>原子批次</strong>过账：净头寸校验通过、最小环核对 " +
        "passed=true / negative_steps=0，6 条腿全部交割，台账全程无负库存；同资产筹码流环净额抵消。"
    },
    ring_split_collateral: {
      cls: "info",
      html: "<strong>本局面看点：</strong>拆约返还按 split_order（RC1→RC2→RC3）逐合同推进，" +
        "每份合同先在副本上预演；环内周转缺口由第三方丁方的抵押物 COL1（筹码×2，托管 ESCROW_D）桥接。" +
        "环清完后桥接偿还、托管筹码复原，丁方随后<strong>撤回抵押物</strong>。结算栏左表是 6 行实际交割，" +
        "右表是必须原主收回的筹码（RCL 清单）。"
    },
    ring_split_deadlock: {
      cls: "warn",
      html: "<strong>本局面看点：</strong>同一最小环、同一拆约顺序，但不启用抵押桥接：" +
        "严格逐笔台账在依赖环上没有天然起点，履行到 RC1 即卡住 → <code>deadlocked_cycle</code>。" +
        "这是<strong>结构循环死锁，不是玩家违约</strong>：无 breach 记录、零交割，台账停在质押后状态。"
    },
    ring_shortage_sim: {
      cls: "key",
      html: "<strong>缺货测试（同时清算）：</strong>丙方布匹初始仅 1，而 RC2 需交付布匹×2（缺 1，即「半份」）。" +
        "原子批次净头寸校验失败 → RR-01 <code>rejected_shortage</code>：<strong>失败合同 RC2 不转移半份资源</strong>" +
        "（transferred_qty=0、transferred_legs=0），整环无一条交割记录；违约归属丙方 C、归入第 1 轮。"
    },
    ring_shortage_split: {
      cls: "key",
      html: "<strong>缺货测试（拆约返还）：</strong>RC1 经抵押桥接后已执行，RC2 预演发现丙方布匹不足且桥接资产是筹码、" +
        "无法补布匹 → 判定为真实缺货（区别于结构死锁）：记 C 当轮违约，逆序冲销 RC1 两腿与一笔桥接（共 3 条 reversal）。" +
        "终态粮食×2 原路退回原主 B、抵押筹码×2 退回丁方 D 的托管账户；<strong>失败合同 RC2 整约零转移</strong>。"
    }
  };

  var KIND_LABEL = {
    sign: "签署", commit: "共同承诺", delivery: "交割",
    termination_notice: "解约通知", termination: "解约生效",
    settlement: "结算", session_closed: "会话关闭", breach: "违约",
    reversal: "冲销返还", deadlock: "循环死锁", pledge: "质押抵押",
    withdraw_collateral: "撤回抵押", bridge_funding: "桥接出资", bridge_repay: "桥接偿还"
  };

  var STATUS_TEXT = {
    pending: "待结算",
    settling: "结算开始",
    executed: "已执行交割",
    blocked_not_committed: "拦截：未获双方共同承诺",
    failed_shortage: "失败：资源不足",
    termination_settlement: "解约生效结算",
    skipped_session_terminated: "跳过：会话已因解约关闭",
    committed: "共同承诺成立",
    draft: "待签署",
    terminated: "已解约",
    skipped_session_terminated_treaty: "随会话关闭",
    settled_simultaneous: "多方同时清算完成（整环原子）",
    settled_split_return: "拆约返还清算完成",
    deadlocked_cycle: "循环死锁（无违约）",
    rejected_shortage: "整环拒绝：一方缺货，零转移",
    rolled_back_after_failure: "失败回滚：已执行部分全额返还"
  };

  var PLAYER_COLOR = { A: "#2f6fed", B: "#16a34a", C: "#7c3aed", D: "#d97706", SYSTEM: "#64748b", ESCROW_D: "#b45309" };
  var ASSET_COLOR = { chip: "#d97706", grain: "#16a34a", cloth: "#2563eb", silk: "#9333ea" };

  var STORE_KEY = "negotreaty.autosave.v1";

  var currentKey = "two_player_after";
  var session = null;
  var recordFilter = "all";
  var verifyState = null;   // { verify: report, binding: binding|null }
  var lastBinding = null;
  var apiOnline = false;
  var ringUI = { mode: "simultaneous", bridge: false };
  var noticeUI = { timing: "after", by: "A" };

  /* ---------------- 小工具 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function cloneSpec(spec) { return JSON.parse(JSON.stringify(spec)); }

  function hm(iso) {
    var m = /T(\d{2}):(\d{2})/.exec(iso || "");
    return m ? m[1] + ":" + m[2] : (iso || "");
  }
  function mdhm(iso) {
    var m = /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || "");
    return m ? m[2] + "-" + m[3] + " " + m[4] + ":" + m[5] : (iso || "");
  }

  function assetName(spec, id) {
    var a = (spec.assets || []).filter(function (x) { return x.id === id; })[0];
    return a ? a.name : id;
  }
  function assetUnit(spec, id) {
    var a = (spec.assets || []).filter(function (x) { return x.id === id; })[0];
    return a && a.unit ? a.unit : "";
  }
  function holderName(spec, id) {
    var p = (spec.players || []).filter(function (x) { return x.id === id; })[0];
    if (p) return p.name;
    var a = (spec.accounts || []).filter(function (x) { return x.id === id; })[0];
    if (a) return a.name || id;
    if (id === "SYSTEM") return "系统";
    return id;
  }
  function playerShort(spec, id) {
    var p = (spec.players || []).filter(function (x) { return x.id === id; })[0];
    return p ? p.name : holderName(spec, id);
  }

  var toastTimer = null;
  function toast(msg, type) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "toast" + (type === "error" ? " toast-error" : type === "ok" ? " toast-ok" : "");
    t.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4200);
  }
  function setStatus(msg) { $("statusLeft").textContent = msg; }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
      return true;
    }
    if (a && b && typeof a === "object" && typeof b === "object") {
      var ka = Object.keys(a), kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (var k of ka) {
        if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
      }
      return true;
    }
    return false;
  }
  function firstDiff(a, b, path) {
    path = path || "$";
    if (deepEqual(a, b)) return null;
    if (a && b && typeof a === "object" && typeof b === "object") {
      var keys = {};
      Object.keys(a).forEach(function (k) { keys[k] = 1; });
      Object.keys(b).forEach(function (k) { keys[k] = 1; });
      for (var k in keys) {
        var d = firstDiff(a[k], b[k], path + "." + k);
        if (d) return d;
      }
    }
    return { path: path, actual: a, expected: b };
  }

  function scriptAction(spec, pred) {
    var a = (spec.script || []).filter(pred)[0];
    return a || null;
  }

  /* ---------------- 局面装载 ---------------- */

  function syncControlDefaults(spec) {
    var rn = scriptAction(spec, function (a) { return a.action === "run_ring"; });
    ringUI = rn
      ? { mode: rn.mode || "simultaneous", bridge: !!rn.bridge }
      : { mode: "simultaneous", bridge: false };
    var nt = scriptAction(spec, function (a) { return a.action === "terminate_notice"; });
    noticeUI = nt ? { timing: nt.time.indexOf("09:20") >= 0 ? "before" : "after", by: nt.by || "A" }
                  : { timing: "after", by: "A" };
  }

  function loadScenario(key) {
    if (!SPECS[key]) key = "two_player_after";
    currentKey = key;
    var spec = cloneSpec(SPECS[key]);
    session = new E.Session(spec);
    syncControlDefaults(spec);
    verifyState = null;
    lastBinding = null;
    recordFilter = "all";
    $("scenarioSelect").value = key;
    var fbtns = document.querySelectorAll("#recordFilters .filter-btn");
    for (var i = 0; i < fbtns.length; i++) fbtns[i].classList.toggle("active", fbtns[i].dataset.filter === "all");
    renderAll();
    setStatus("已载入局面：" + spec.title + "。可在左侧逐步操作，或点「一键跑完本局面脚本」。");
    autosave();
  }

  function runCanonicalScript() {
    var spec = cloneSpec(SPECS[currentKey]);
    session = new E.Session(spec);
    syncControlDefaults(spec);
    session.runScript();
    verifyState = null;
    lastBinding = null;
    renderAll();
    autosave();
    setStatus("规范脚本已跑完：" + spec.title + "（记录 " + session.records.length + " 条）。可点「独立复算」核对。");
    toast("已按规范时间线跑完「" + spec.title + "」，共 " + session.records.length + " 条履约记录", "ok");
  }

  function runAction(fn, okMsg) {
    try {
      var ret = fn();
      verifyState = null;
      renderAll();
      autosave();
      if (okMsg) toast(okMsg, "ok");
      return ret;
    } catch (err) {
      toast("操作被引擎拒绝：" + (err && err.message ? err.message : err), "error");
      setStatus("操作失败：" + (err && err.message ? err.message : err));
      renderAll();
    }
  }

  /* ---------------- 总渲染 ---------------- */

  function renderAll() {
    renderMeta();
    renderActions();
    renderInventory();
    renderViz();
    renderSettlement();
    renderRecords();
    renderVerify();
  }

  function renderMeta() {
    var spec = session.spec;
    $("scenarioDesc").innerHTML =
      "<strong style='color:#1e3157'>" + esc(spec.title) + "</strong>　" + esc(spec.description || "");
    $("vizTitle").textContent = (spec.treaties && spec.treaties.length) ? "条约交换条件与相邻期限时间线" : "最小交易环与抵押物流向";
  }

  /* ---------------- 操作面板 ---------------- */

  function statusBadge(text, cls) {
    return '<span class="badge badge-' + cls + '">' + esc(text) + "</span>";
  }

  function renderActions() {
    var spec = session.spec;
    var guide = GUIDE[currentKey];
    var html = "";
    if (guide) html += '<div class="expect-note ' + guide.cls + '">' + guide.html + "</div>";

    if (spec.treaties && spec.treaties.length) {
      html += renderTwoPlayerActions(spec);
    } else if (spec.rings && spec.rings.length) {
      html += renderRingActions(spec);
    }
    $("actionPanel").innerHTML = html;
  }

  function treatyStatusBadge(tid) {
    var st = session.treatyState[tid];
    var s = st ? st.status : "draft";
    var map = {
      draft: ["待双方签署", "muted"],
      committed: ["已共同承诺 · 可履行", "ok"],
      executed: ["已履行交割", "ok"],
      terminated: ["已提前解约", "purple"],
      blocked_not_committed: ["未承诺被门控", "bad"],
      breached: ["违约（归入当轮）", "bad"],
      skipped_session_terminated: ["随会话关闭", "muted"]
    };
    var m = map[s] || [s, "muted"];
    return statusBadge(m[0], m[1]);
  }

  function renderTwoPlayerActions(spec) {
    var html = '<div class="action-block"><h4>① 双方签署交换条件（合同只在共同承诺后执行）</h4>';
    spec.treaties.forEach(function (t) {
      var st = session.treatyState[t.id] || { signatures: {}, committed: false };
      html += '<div class="treaty-card" style="margin-bottom:10px">';
      html += '<div class="treaty-head"><span class="t-title">' + esc(t.id + " · " + t.title) + "</span>" + treatyStatusBadge(t.id) + "</div>";
      html += '<div class="treaty-body">';
      t.terms.forEach(function (leg) {
        html += '<div class="term-line">' +
          '<span class="party-chip party-' + leg.from + '">' + esc(playerShort(spec, leg.from)) + "</span>" +
          '<span class="term-arrow">──▶</span>' +
          '<span class="party-chip party-' + leg.to + '">' + esc(playerShort(spec, leg.to)) + "</span>" +
          '<span class="flow-asset">' + esc(assetName(spec, leg.asset)) + "</span>" +
          '<span class="flow-qty">×' + leg.qty + (assetUnit(spec, leg.asset) ? " " + assetUnit(spec, leg.asset) : "") + "</span>" +
          '<span class="mono muted">' + esc(leg.id) + "</span></div>";
      });
      if (t.early_termination) {
        html += '<div class="clause-box">条款 <code>' + esc(t.early_termination.clause_id) + "</code>：" +
          esc(t.early_termination.text) + "</div>";
      }
      html += '<div class="sig-row">';
      t.parties.forEach(function (p) {
        var signedTime = st.signatures[p];
        var colorCls = p === "A" ? "btn-sign-a" : "btn-sign-b";
        var btnLabel = (p === "A" ? "甲方" : "乙方") + "签署 " + t.id;
        html += '<button type="button" class="btn btn-sm ' + colorCls + '" data-act="sign" ' +
          'data-treaty="' + esc(t.id) + '" data-player="' + esc(p) + '" ' +
          (signedTime ? "disabled" : "") + ">" +
          (signedTime ? "✓ 已签署（" + hm(signedTime) + "）" : esc(btnLabel)) + "</button>";
        if (signedTime) html += '<span class="sig-state signed">' + esc(playerShort(spec, p)) + " 于 " + mdhm(signedTime) + "</span>";
      });
      if (st.committed) html += statusBadge("共同承诺成立", "ok");
      html += "</div></div></div>";
    });
    html += "</div>";

    // ② 提前解约通知
    var ecTreaty = spec.treaties.filter(function (t) { return t.early_termination; })[0];
    if (ecTreaty) {
      var noticeSent = session.notices.some(function (n) { return n.treaty_id === ecTreaty.id; });
      html += '<div class="action-block"><h4>② 送达提前解约通知（条款裁决影响哪次结算）</h4>';
      html += '<div class="action-row"><span class="muted">送达时点：</span>' +
        '<div class="seg" id="timingSeg">' +
        '<button type="button" data-timing="before" class="' + (noticeUI.timing === "before" ? "active" : "") + '">截止前 09:20（早于 S1 截止 09:30）</button>' +
        '<button type="button" data-timing="after" class="' + (noticeUI.timing === "after" ? "active" : "") + '">截止后 09:35（已过 S1 截止）</button>' +
        "</div></div>";
      html += '<div class="action-row"><span class="muted">送达方：</span><select id="noticeBySelect" class="select" style="min-width:160px">' +
        ecTreaty.parties.map(function (p) {
          return '<option value="' + p + '"' + (noticeUI.by === p ? " selected" : "") + ">" +
            esc(playerShort(spec, p)) + "（" + p + "）</option>";
        }).join("") + "</select>" +
        '<button type="button" class="btn btn-warn" data-act="notice" data-treaty="' + esc(ecTreaty.id) + '" ' +
        (noticeSent ? "disabled" : "") + ">送达解约通知</button>";
      if (noticeSent) {
        html += '<span class="muted">通知已送达；重置局面可换时点再试。</span>';
      }
      html += "</div>";
      session.notices.forEach(function (n) {
        html += '<div class="action-row"><span class="badge badge-purple">NTC-' + esc(String(session.notices.indexOf(n) + 1).padStart(3, "0")) +
          "</span><span class='mono'>" + mdhm(n.time) + "</span><span>" + esc(playerShort(spec, n.by)) + " 送达 → 条款裁决影响 " +
          "<strong>" + esc(n.resolved_settlement || "无") + "</strong></span></div>";
      });
      html += "</div>";
    }

    // ③ 结算
    html += '<div class="action-block"><h4>③ 运行相邻期限结算（履行顺序受资源与承诺约束）</h4>';
    spec.settlements.forEach(function (s) {
      var st = session.settlementState[s.id];
      var run = !!st;
      var statusCls = !st ? "muted" :
        (st.status === "executed" ? "ok" : st.status === "termination_settlement" ? "purple" :
         st.status === "blocked_not_committed" ? "bad" : st.status.indexOf("skipped") >= 0 ? "muted" : "warn");
      html += '<div class="action-row" style="justify-content:space-between;border:1px solid var(--line);border-radius:10px;padding:9px 12px;margin-bottom:8px">' +
        "<div><strong>" + esc(s.id) + "</strong> · " + esc(s.period || "") +
        '　<span class="muted">截止 ' + hm(s.cutoff_time) + " / 结算 " + hm(s.settle_time) +
        "　条约 " + esc((s.treaty_ids || []).join("、")) + "</span></div>" +
        '<div style="display:flex;gap:8px;align-items:center">' +
        statusBadge(STATUS_TEXT[st ? st.status : "pending"] || (st ? st.status : "待结算"), statusCls) +
        '<button type="button" class="btn btn-primary btn-sm" data-act="settle" data-sid="' + esc(s.id) +
        '" data-time="' + esc(s.settle_time) + '" ' + (run ? "disabled" : "") + ">运行 " + esc(s.id) + " @" + hm(s.settle_time) + "</button>" +
        "</div></div>";
    });
    html += '<p class="muted" style="margin:4px 0 0">提示：未双方共同承诺时结算会被门控拦截且零转移；已运行的结算不可重复，点「重置局面」可重放。</p>';
    html += "</div>";
    return html;
  }

  function renderRingActions(spec) {
    var html = '<div class="action-block"><h4>① 第三方抵押物（交易环外资产）</h4>';
    (spec.collateral || []).forEach(function (c) {
      var cs = session.collateralState[c.id] || { pledged: false, withdrawn: false };
      html += '<div class="action-row" style="margin-bottom:8px">' +
        '<span class="party-chip party-' + c.owner + '">' + esc(playerShort(spec, c.owner)) + "</span>" +
        "<span>" + esc(c.name) + "</span>" +
        '<span class="flow-qty">' + esc(assetName(spec, c.asset)) + "×" + c.qty + "</span>" +
        '<span class="mono muted">托管账户 ' + esc(c.account) + "</span>" +
        '<button type="button" class="btn btn-sign-b btn-sm" data-act="pledge" data-cid="' + esc(c.id) + '" ' +
        (cs.pledged ? "disabled" : "") + ">" + (cs.pledged ? "✓ 已质押入托管" : "质押抵押物入环") + "</button>" +
        '<button type="button" class="btn btn-warn btn-sm" data-act="withdraw" data-cid="' + esc(c.id) + '" ' +
        (cs.pledged && !cs.withdrawn ? "" : "disabled") + ">第三方撤回抵押物</button>" +
        (cs.withdrawn ? statusBadge("抵押物已由原主 D 收回", "teal") : "") +
        "</div>";
    });
    html += "</div>";

    var ring = spec.rings[0];
    var ringRunDone = Object.keys(session.reports).length > 0;
    html += '<div class="action-block"><h4>② 运行最小环清算（两种清算路径对照）</h4>';
    html += '<div class="action-row"><span class="muted">清算模式：</span>' +
      '<div class="seg" id="modeSeg">' +
      '<button type="button" data-mode="simultaneous" class="' + (ringUI.mode === "simultaneous" ? "active" : "") + '">多方同时清算（整环原子）</button>' +
      '<button type="button" data-mode="split_return" class="' + (ringUI.mode === "split_return" ? "active" : "") + '">拆约返还（逐合同+回滚）</button>' +
      "</div></div>";
    html += '<div class="action-row"><label class="check-row"><input type="checkbox" id="bridgeCheck" ' +
      (ringUI.bridge ? "checked" : "") + '>启用第三方抵押桥接（仅拆约模式需要）</label>' +
      '<label class="check-row"><input type="checkbox" id="shortageCheck" ' +
      (currentKey.indexOf("ring_shortage") === 0 ? "checked" : "") + ">制造一方缺货（丙方布匹 2→1）</label></div>";
    html += '<div class="action-row"><button type="button" class="btn btn-primary" data-act="ring" ' +
      (ringRunDone ? "disabled" : "") + ">运行环清算 " + esc(ring.id) + "（11:05 · 第 1 轮）</button>" +
      (ringRunDone ? '<span class="muted">本轮环清算已完成；点「重置局面」可换模式重跑。</span>' : "") +
      "</div>";
    html += '<p class="muted" style="margin:6px 0 0">环定义：' + esc(ring.name) +
      "；拆约顺序 " + esc((ring.split_order || []).join(" → ")) + "；依赖环 " +
      esc(ring.contracts.map(function (c) { return c.id; }).join(" / ")) + " 互相依赖构成环。</p>";
    html += "</div>";
    return html;
  }

  /* ---------------- 库存 ---------------- */

  function renderInventory() {
    var spec = session.spec;
    var html = "";
    var holders = (spec.players || []).map(function (p) { return { id: p.id, name: p.name, account: false }; });
    (spec.accounts || []).forEach(function (a) { holders.push({ id: a.id, name: a.name || a.id, account: true }); });
    holders.forEach(function (h) {
      var bal = session.ledger.balances[h.id] || {};
      html += '<div class="inv-card' + (h.account ? " is-account" : "") + '">' +
        '<div class="inv-head"><span class="inv-name">' + esc(h.name) + '</span>' +
        '<span class="inv-id">' + esc(h.id) + (h.account ? " · 托管" : "") + "</span></div>" +
        '<div class="inv-assets">';
      (spec.assets || []).forEach(function (a) {
        var qty = Number(bal[a.id] || 0);
        html += '<span class="asset-pill' + (qty === 0 ? " zero" : "") + '">' +
          '<span class="a-name">' + esc(a.name) + "</span><span class='a-qty'>" + qty + "</span>" +
          (a.unit ? '<span class="muted" style="font-size:11px">' + esc(a.unit) + "</span>" : "") +
          "</span>";
      });
      html += "</div></div>";
    });
    $("inventoryPanel").innerHTML = html;
  }

  /* ---------------- 可视化 ---------------- */

  function renderViz() {
    var spec = session.spec;
    if (spec.treaties && spec.treaties.length) {
      $("vizPanel").innerHTML = renderTwoPlayerViz(spec);
    } else {
      $("vizPanel").innerHTML = renderRingViz(spec);
    }
  }

  function deliveryKeySet() {
    var delivered = {}, reversed = {};
    session.records.forEach(function (r) {
      if (r.kind === "delivery" && r.contract_id) delivered[r.contract_id + "|" + r.asset] = r;
      if (r.kind === "reversal" && r.contract_id) reversed[r.contract_id + "|" + r.asset] = r;
    });
    return { delivered: delivered, reversed: reversed };
  }

  function renderTwoPlayerViz(spec) {
    var html = '<div class="viz-body"><div class="diagram-2p">';
    var a = spec.players[0], b = spec.players[1];
    html += '<div class="diagram-node node-A"><div class="dn-name">' + esc(a.name) + '</div><div class="dn-id">' + esc(a.id) + "</div></div>";
    html += '<div class="diagram-flows">';
    var delivRecs = session.records.filter(function (r) { return r.kind === "delivery"; });
    spec.treaties.forEach(function (t) {
      t.terms.forEach(function (leg) {
        var rec = delivRecs.filter(function (r) {
          return r.treaty_id === t.id && r.leg_id === leg.id;
        })[0];
        var stateHtml = rec ? '<span class="badge badge-ok" style="margin-left:auto">✓ 已交割 ' + hm(rec.public_time) + "</span>"
                            : '<span class="badge badge-muted" style="margin-left:auto">未交割</span>';
        html += '<div class="flow-row"><span class="party-chip party-' + leg.from + '">' + esc(leg.from) + "</span>" +
          '<span class="flow-arrow">──▶</span><span class="party-chip party-' + leg.to + '">' + esc(leg.to) + "</span>" +
          '<span class="flow-asset">' + esc(assetName(spec, leg.asset)) + "</span>" +
          '<span class="flow-qty">×' + leg.qty + "</span>" + stateHtml + "</div>";
      });
    });
    html += "</div>";
    html += '<div class="diagram-node node-B"><div class="dn-name">' + esc(b.name) + '</div><div class="dn-id">' + esc(b.id) + "</div></div>";
    html += "</div>";

    // 时间线：四个关键锚点（两个截止 + 两个结算），通知标记叠加到受影响结算
    var notices = session.notices;
    html += '<div class="timeline"><div class="timeline-track"><div class="tl-line"></div>';
    var anchors = [
      { time: "2026-12-04T09:30:00+08:00", timeLabel: "09:30", label: "S1 截止", cls: "cutoff", tag: "P1 · T1" },
      { time: "2026-12-04T09:40:00+08:00", timeLabel: "09:40", label: "S1 结算", cls: settleAnchorClass(session, "S1"), tag: settleAnchorText(session, "S1") },
      { time: "2026-12-04T10:00:00+08:00", timeLabel: "10:00", label: "S2 截止", cls: "cutoff", tag: "P2 · T2" },
      { time: "2026-12-04T10:10:00+08:00", timeLabel: "10:10", label: "S2 结算", cls: settleAnchorClass(session, "S2"), tag: settleAnchorText(session, "S2") }
    ];
    // 通知标记插入到对应锚点文字
    var noticeMark = {};
    notices.forEach(function (n) { noticeMark[n.resolved_settlement] = n; });
    anchors.forEach(function (an) {
      var extra = "";
      var sid = an.label.indexOf("S1") === 0 ? "S1" : an.label.indexOf("S2") === 0 ? "S2" : null;
      if (sid && noticeMark[sid]) {
        extra = '<div class="tl-tag terminated">通知 ' + hm(noticeMark[sid].time) + " 影响本结算</div>";
      } else if (an.cls === "hot") {
        extra = '<div class="tl-tag terminated">解约生效 · 零交割</div>';
      } else if (an.cls === "done") {
        extra = '<div class="tl-tag settle">实际交割</div>';
      } else {
        extra = '<div class="tl-tag cutoff">' + esc(an.tag) + "</div>";
      }
      html += '<div class="tl-item ' + an.cls + '"><div class="tl-time">' + an.timeLabel + "</div>" +
        '<div class="tl-label">' + esc(an.label) + "</div>" + extra + "</div>";
    });
    html += "</div></div>";

    // 条款裁决结论条
    if (notices.length) {
      var n0 = notices[notices.length - 1];
      html += '<div class="expect-note ' + (n0.resolved_settlement === "S1" ? "warn" : "info") +
        '" style="margin-top:12px">裁决记录：通知于 ' + mdhm(n0.time) + " 送达，条款规则 " +
        "<code>first_settlement_with_cutoff_at_or_after_notice</code> → 受影响结算 = <strong>" +
        esc(n0.resolved_settlement || "无") + "</strong>。</div>";
    }
    html += "</div>";
    return html;
  }

  function settleAnchorClass(sess, sid) {
    var st = sess.settlementState[sid];
    if (!st) return "";
    if (st.status === "executed") return "done";
    if (st.status === "termination_settlement") return "hot";
    if (st.status.indexOf("skipped") >= 0) return "";
    if (st.status === "blocked_not_committed") return "hot";
    return "";
  }
  function settleAnchorText(sess, sid) {
    var st = sess.settlementState[sid];
    if (!st) return "待结算";
    return STATUS_TEXT[st.status] || st.status;
  }

  function renderRingViz(spec) {
    var ring = spec.rings[0];
    var state = deliveryKeySet();
    var failedCids = {}, deadlockCids = {};
    session.result().reports.forEach(function (rp) {
      (rp.failed_contracts || []).forEach(function (fc) {
        if (fc.kind === "cycle_deadlock") deadlockCids[fc.contract_id] = fc;
        else failedCids[fc.contract_id] = fc;
      });
    });

    var W = 760, H = 470;
    var nodes = {
      A: { x: 392, y: 86, w: 118, h: 54, cls: "node-A", fill: "#e8f0fe", stroke: "#9dbcf3" },
      B: { x: 150, y: 386, w: 118, h: 54, cls: "node-B", fill: "#e7f6ec", stroke: "#9ad6b2" },
      C: { x: 634, y: 386, w: 118, h: 54, cls: "node-C", fill: "#f1eafe", stroke: "#ddccfa" }
    };
    var D = { x: 104, y: 78, w: 132, h: 52 };
    var ESC = { x: 104, y: 214, w: 132, h: 52 };

    function nodeCenter(id) { return { x: nodes[id].x, y: nodes[id].y }; }
    function boundaryPoint(cx, cy, tx, ty, r) {
      var dx = tx - cx, dy = ty - cy, dist = Math.sqrt(dx * dx + dy * dy) || 1;
      return { x: cx + dx / dist * r, y: cy + dy / dist * r };
    }
    function qPoint(p0, c, p1, t) {
      var u = 1 - t;
      return { x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x,
               y: u * u * p0.y + 2 * u * t * c.y + t * t * p1.y };
    }

    var svg = '<svg class="ring-svg" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="最小交易环图">';
    // 箭头 marker（按资产色）
    svg += "<defs>";
    Object.keys(ASSET_COLOR).forEach(function (a) {
      svg += '<marker id="arr-' + a + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
        '<path d="M0,0 L10,5 L0,10 z" fill="' + ASSET_COLOR[a] + '"/></marker>';
    });
    svg += '<marker id="arr-gray" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#94a3b8"/></marker>';
    svg += '<marker id="arr-red" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#dc2626"/></marker>';
    svg += '<marker id="arr-teal" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#0f766e"/></marker>';
    svg += "</defs>";

    // 依赖环说明虚线（外环三角）
    var depPts = [{ x: 392, y: 40 }, { x: 96, y: 430 }, { x: 690, y: 430 }];
    svg += '<path class="dep-path" d="M' + depPts[0].x + "," + depPts[0].y +
      " L" + depPts[1].x + "," + depPts[1].y + " L" + depPts[2].x + "," + depPts[2].y + " Z\" marker-end=\"url(#arr-gray)\"/>";

    // 抵押物流向（D -> ESCROW_D）
    var cs = session.collateralState["COL1"] || {};
    var colColor = cs.withdrawn ? "#0f766e" : cs.pledged ? "#d97706" : "#94a3b8";
    var colDash = cs.withdrawn ? "" : (cs.pledged ? "" : ' stroke-dasharray="6 5"');
    svg += '<path class="edge-path" d="M' + D.x + "," + (D.y + 26) + " L" + ESC.x + "," + (ESC.y - 26) +
      '" stroke="' + colColor + '"' + colDash + ' marker-end="url(#' + (cs.withdrawn ? "arr-teal" : cs.pledged ? "arr-chip" : "arr-gray") + ')"/>';
    var colMid = { x: D.x, y: (D.y + ESC.y) / 2 };
    svg += '<text class="edge-label" x="' + colMid.x + '" y="' + (colMid.y - 6) + '" fill="' + colColor +
      '" stroke="#f8fafc" stroke-width="4" paint-order="stroke">筹码×2 抵押</text>';
    svg += '<text class="edge-label" x="' + colMid.x + '" y="' + (colMid.y + 12) + '" fill="' + colColor +
      '" style="font-size:11px">' + (cs.withdrawn ? "已撤回 · 原主 D 收回" : cs.pledged ? "质押中 · 托管账户" : "未质押") + "</text>";

    // 环腿
    var contractAnchor = { RC1: { x: 250, y: 238 }, RC2: { x: 392, y: 448 }, RC3: { x: 540, y: 238 } };
    ring.contracts.forEach(function (c) {
      var pair = c.parties;
      var c0 = nodeCenter(pair[0]), c1 = nodeCenter(pair[1]);
      var dx = c1.x - c0.x, dy = c1.y - c0.y;
      var dist = Math.sqrt(dx * dx + dy * dy) || 1;
      var nx = -dy / dist, ny = dx / dist;
      c.legs.forEach(function (leg, idx) {
        var src = nodes[leg.from] ? nodeCenter(leg.from) : c0;
        var dst = nodes[leg.to] ? nodeCenter(leg.to) : c1;
        var p0 = boundaryPoint(src.x, src.y, dst.x, dst.y, 34);
        var p1 = boundaryPoint(dst.x, dst.y, src.x, src.y, 34);
        var sign = idx === 0 ? 1 : -1;
        var off = 58 * sign;
        var cx = (p0.x + p1.x) / 2 + nx * off;
        var cy = (p0.y + p1.y) / 2 + ny * off;
        var key = c.id + "|" + leg.asset;
        var isRev = !!state.reversed[key];
        var isDel = !!state.delivered[key];
        var cFailed = failedCids[c.id];
        var cDeadlocked = deadlockCids[c.id];
        var color = ASSET_COLOR[leg.asset] || "#475569";
        var stroke = color, dash = "", marker = "arr-" + leg.asset;
        if (isRev) { stroke = "#94a3b8"; dash = ' stroke-dasharray="7 5"'; marker = "arr-gray"; }
        else if (cDeadlocked && !isDel) { stroke = "#94a3b8"; dash = ' stroke-dasharray="8 5"'; marker = "arr-gray"; }
        else if (cFailed && !isDel) { stroke = "#dc2626"; dash = ' stroke-dasharray="8 5"'; marker = "arr-red"; }
        else if (isDel) { stroke = color; }
        svg += '<path class="edge-path" d="M' + p0.x.toFixed(1) + "," + p0.y.toFixed(1) +
          " Q" + cx.toFixed(1) + "," + cy.toFixed(1) + " " + p1.x.toFixed(1) + "," + p1.y.toFixed(1) +
          '" stroke="' + stroke + '"' + dash + ' marker-end="url(#' + marker + ')"/>';
        var lp = qPoint(p0, { x: cx, y: cy }, p1, 0.5);
        var label = assetName(spec, leg.asset) + "×" + leg.qty;
        if (isRev) label += "（已返还）";
        else if (cDeadlocked && !isDel) label += "（死锁未启动）";
        else if (cFailed && !isDel) label += "（缺货拒付）";
        svg += '<text class="edge-label" x="' + lp.x.toFixed(1) + '" y="' + (lp.y - 6).toFixed(1) +
          '" fill="' + stroke + '" stroke="#f8fafc" stroke-width="4" paint-order="stroke">' + esc(label) + "</text>";
      });
      // 合同编号锚点
      var an = contractAnchor[c.id] || { x: 380, y: 250 };
      svg += '<text class="dep-label" x="' + an.x + '" y="' + an.y +
        '" stroke="#f8fafc" stroke-width="4" paint-order="stroke">' + esc(c.id) + " · " + esc(c.title.split("·")[0].replace(/环约./, "")) + "</text>";
    });

    // 节点（最后绘制，盖住线端）
    Object.keys(nodes).forEach(function (pid) {
      var n = nodes[pid];
      var p = (spec.players || []).filter(function (x) { return x.id === pid; })[0];
      svg += '<rect class="node-rect" x="' + (n.x - n.w / 2) + '" y="' + (n.y - n.h / 2) +
        '" width="' + n.w + '" height="' + n.h + '" rx="12" fill="' + n.fill + '" stroke="' + n.stroke + '"/>';
      svg += '<text class="node-text" x="' + n.x + '" y="' + (n.y - 4) + '">' + esc(p ? p.name : pid) + "</text>";
      svg += '<text class="node-sub" x="' + n.x + '" y="' + (n.y + 16) + '">' + esc(pid) + "</text>";
    });
    // D 与托管节点
    var dp = (spec.players || []).filter(function (x) { return x.id === "D"; })[0];
    svg += '<rect class="node-rect" x="' + (D.x - D.w / 2) + '" y="' + (D.y - D.h / 2) +
      '" width="' + D.w + '" height="' + D.h + '" rx="12" fill="#fdf1e0" stroke="#f0d3a8"/>';
    svg += '<text class="node-text" x="' + D.x + '" y="' + (D.y - 3) + '" style="font-size:13.5px">' + esc(dp ? dp.name : "丁方") + "</text>";
    svg += '<text class="node-sub" x="' + D.x + '" y="' + (D.y + 15) + '">D · 第三方</text>';
    var acct = (spec.accounts || []).filter(function (x) { return x.id === "ESCROW_D"; })[0];
    svg += '<rect class="node-rect" x="' + (ESC.x - ESC.w / 2) + '" y="' + (ESC.y - ESC.h / 2) +
      '" width="' + ESC.w + '" height="' + ESC.h + '" rx="12" fill="#fbf7ef" stroke="#ecd9b8"/>';
    svg += '<text class="node-text" x="' + ESC.x + '" y="' + (ESC.y - 3) + '" style="font-size:13px">' + esc(acct ? acct.name : "托管账户") + "</text>";
    svg += '<text class="node-sub" x="' + ESC.x + '" y="' + (ESC.y + 15) + '">ESCROW_D</text>';

    svg += "</svg>";

    var legend = '<div class="ring-legend">';
    Object.keys(ASSET_COLOR).forEach(function (a) {
      legend += '<span><span class="legend-swatch" style="background:' + ASSET_COLOR[a] + '"></span>' +
        esc(assetName(spec, a)) + "流</span>";
    });
    legend += '<span><span class="legend-swatch" style="background:#94a3b8"></span>依赖环 / 已冲销</span>';
    legend += '<span><span class="legend-swatch" style="background:#dc2626"></span>缺货失败腿</span>';
    legend += "</div>";
    var chain = '<div class="expect-note info" style="margin-top:10px">依赖环（一条交换依赖另一条先交货）：' +
      "<strong>RC1 依赖 RC3 → RC3 依赖 RC2 → RC2 依赖 RC1</strong>，最小环长度 3；" +
      "图中实线为资产流，灰色虚线三角为依赖环。运行后线条按实测着色（资产色实线＝已交割，灰虚线＝拆约返还或死锁未启动，红虚线＝缺货拒付）。</div>";
    return '<div class="viz-body"><div class="ring-svg-wrap">' + svg + "</div>" + legend + chain + "</div>";
  }

  /* ---------------- 结算栏 ---------------- */

  function renderSettlement() {
    var result = session.result();
    var delivered = [];
    result.reports.forEach(function (rp) {
      (rp.delivered || []).forEach(function (d) { delivered.push(d); });
    });
    $("deliveredCount").textContent = delivered.length;
    var db = $("deliveredTable").querySelector("tbody");
    if (!delivered.length) {
      db.innerHTML = '<tr class="empty-row"><td colspan="5">尚无实际交割：签署并运行结算/环清算后，这里列出真正过账的资产。</td></tr>';
    } else {
      db.innerHTML = delivered.map(function (d) {
        return "<tr><td class='mono'>" + esc(d.record_id || "") + "</td>" +
          "<td><strong>" + esc(d.asset_name || d.asset) + "</strong></td>" +
          "<td class='mono'><strong>" + d.qty + "</strong></td>" +
          "<td>" + esc(d.from_player_name || holderName(session.spec, d.from_player)) +
          ' <span class="term-arrow">→</span> ' + esc(d.to_player_name || holderName(session.spec, d.to_player)) + "</td>" +
          '<td class="time-mono" title="' + esc(d.public_time) + '">' + mdhm(d.public_time) + "</td></tr>";
      }).join("");
    }

    var reclaims = result.reclaims;
    $("reclaimCount").textContent = reclaims.length;
    var rb = $("reclaimTable").querySelector("tbody");
    if (!reclaims.length) {
      rb.innerHTML = '<tr class="empty-row"><td colspan="6">暂无原主收回记录。拆约回滚、桥接未偿或第三方撤回抵押物时，这里逐项列明必须原主收回的筹码/资产。</td></tr>';
    } else {
      rb.innerHTML = reclaims.map(function (r) {
        return "<tr><td class='mono'>" + esc(r.id) + "</td>" +
          "<td><strong>" + esc(r.asset_name || r.asset) + "</strong></td>" +
          '<td class="mono"><strong>' + r.qty + "</strong></td>" +
          "<td>" + esc(r.original_owner_name || holderName(session.spec, r.original_owner)) +
          ' <span class="mono muted">(' + esc(r.original_owner) + ")</span></td>" +
          "<td>" + esc(holderName(session.spec, r.current_holder)) +
          ' <span class="mono muted">(' + esc(r.current_holder) + ")</span></td>" +
          "<td>" + esc(r.reason || r.source || "") + ' <span class="mono muted">[' + esc(r.source) + "]</span></td></tr>";
      }).join("");
    }

    // 报告卡片
    var cards = "";
    if (!result.reports.length) {
      cards += '<div class="report-card rc-info"><div class="report-top"><span class="report-id">尚无结算报告</span></div>' +
        '<div class="report-detail">运行双人结算或环清算后，此处显示每份结算/环批次的裁决状态、交割数、库存核对与失败合同。</div></div>';
    }
    result.reports.forEach(function (rp) {
      var key = rp.ring_run_id || rp.settlement_id;
      var cls = "rc-info";
      var st = rp.status || "";
      if (st === "executed" || st === "settled_simultaneous" || st === "settled_split_return") cls = "rc-ok";
      else if (st === "rejected_shortage" || st === "rolled_back_after_failure" || st === "failed_shortage") cls = "rc-bad";
      else if (st === "deadlocked_cycle" || st === "termination_settlement" || st.indexOf("skipped") >= 0 || st === "blocked_not_committed") cls = "rc-warn";
      cards += '<div class="report-card ' + cls + '"><div class="report-top">' +
        '<span class="report-id">' + esc(key) + "</span>" +
        '<span class="report-status-text">' + esc(STATUS_TEXT[st] || st) + "</span>" +
        (rp.mode ? statusBadge(rp.mode === "simultaneous" ? "同时清算" : "拆约返还", rp.mode === "simultaneous" ? "info" : "purple") : "") +
        (rp.inventory_check ? statusBadge(rp.inventory_check.passed ? "最小环库存核对通过" : "库存核对未过", rp.inventory_check.passed ? "ok" : "bad") : "") +
        "</div><div class='report-detail'>";
      var bits = [];
      bits.push("实际交割 <strong>" + (rp.delivered || []).length + "</strong> 腿");
      if (rp.cycle) bits.push("最小环 " + rp.cycle.length + " 环：" + rp.cycle.join(" → "));
      if (rp.order) bits.push("拆约顺序 " + rp.order.join(" → "));
      if (rp.inventory_check) bits.push("负库存步数 " + rp.inventory_check.negative_steps + "，终态非负=" + rp.inventory_check.final_non_negative);
      if (rp.rollbacks && rp.rollbacks.length) bits.push("冲销 " + rp.rollbacks.length + " 条");
      if (rp.reclaims && rp.reclaims.length) bits.push("返还清单 " + rp.reclaims.length + " 项");
      if (rp.terminated) bits.push("本次结算按解约处理，待履行条件取消");
      cards += bits.join("　·　");
      cards += "</div>";
      (rp.failed_contracts || []).forEach(function (fc) {
        var sf = fc.shortfall || {};
        if (fc.kind === "cycle_deadlock") {
          cards += '<div class="report-detail" style="margin-top:6px;color:#92400e"><strong>结构循环死锁：</strong>合同 ' +
            esc(fc.contract_id) + " 在拆约顺序下无天然起点可启动（探测缺口 " + esc(assetName(session.spec, sf.asset)) +
            " 需 " + sf.required + " / 有 " + sf.available + " 只是顺序卡住的表象）；依赖环整体净头寸可行，" +
            "<strong>故不记违约</strong>，本合同零转移、无 breach。</div>";
        } else {
          cards += '<div class="shortfall-box">失败合同 <strong>' + esc(fc.contract_id) + "</strong>（归属 " +
            esc(playerShort(session.spec, fc.owner_player || fc.owner)) + "）：" +
            esc(assetName(session.spec, sf.asset)) + " 需 " + sf.required + "、仅有 " + sf.available +
            "、缺 " + sf.missing + "；<strong>" + esc(fc.rule || "失败合同整约零转移") + "</strong>" +
            "（transferred_qty=" + fc.transferred_qty + "，transferred_legs=" + fc.transferred_legs + "）。</div>";
        }
      });
      cards += "</div>";
    });
    $("reportCards").innerHTML = cards;
  }

  /* ---------------- 履约记录表 ---------------- */

  var FILTER_KINDS = {
    sign: ["sign", "commit"],
    delivery: ["delivery"],
    termination: ["termination_notice", "termination", "session_closed"],
    breach: ["breach"],
    rollback: ["reversal", "deadlock", "bridge_funding", "bridge_repay"]
  };

  function recResultText(r) {
    switch (r.kind) {
      case "sign": return "签署成功" + (r.treaty_id ? " · " + r.treaty_id : "");
      case "commit": return "双方签齐 → 合同成立";
      case "delivery":
        return esc(assetName(session.spec, r.asset)) + "×" + r.qty + " " + esc(r.from_player) + "→" + esc(r.to_player) +
          (r.settlement_id ? " · " + r.settlement_id : r.contract_id ? " · " + r.contract_id : "");
      case "termination_notice": return "裁决影响 " + (r.resolved_settlement || "无");
      case "termination": return "生效于 " + r.affected_settlement + " · 零交割";
      case "settlement": return STATUS_TEXT[r.status] || r.status || "";
      case "session_closed": return "会话关闭 · 零交割";
      case "breach":
        return "缺货缺 " + ((r.shortfall && r.shortfall.missing) != null ? r.shortfall.missing : "?") +
          " · 合同零转移 · 第 " + r.round + " 轮";
      case "reversal": return "冲销 " + r.reverses_record_id + " 并原路退回";
      case "deadlock": return "依赖环死锁 · 零转移（非违约）";
      case "pledge": return "抵押物 " + r.asset + "×" + r.qty + " 入 " + r.escrow;
      case "withdraw_collateral": return "第三方收回抵押物";
      case "bridge_funding": return "桥接出资（须归还）";
      case "bridge_repay": return "桥接偿还回托管";
      default: return r.status || "";
    }
  }

  function renderRecords() {
    var tbody = $("recordsTable").querySelector("tbody");
    var recs = session.records.slice().sort(function (a, b) { return a.seq - b.seq; });
    if (recordFilter !== "all") {
      var kinds = FILTER_KINDS[recordFilter] || [];
      recs = recs.filter(function (r) { return kinds.indexOf(r.kind) >= 0; });
    }
    if (!recs.length) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="8">当前筛选下暂无记录。</td></tr>';
      return;
    }
    tbody.innerHTML = recs.map(function (r) {
      var color = PLAYER_COLOR[r.owner_player] || "#64748b";
      var rowCls = r.kind === "breach" ? "row-breach" : (r.kind === "reversal" ? "row-rollback" : "");
      var owner = r.owner_name || (r.owner_player === "SYSTEM" ? "系统" : holderName(session.spec, r.owner_player));
      return '<tr class="' + rowCls + '">' +
        '<td>' + esc(r.id) + "</td>" +
        '<td class="mono">' + r.seq + "</td>" +
        "<td>第 " + r.round + " 轮</td>" +
        '<td><span class="player-tag"><span class="player-dot" style="background:' + color + '"></span>' +
        esc(owner) + ' <span class="mono muted">' + esc(r.owner_player) + "</span></span></td>" +
        '<td class="time-mono" title="' + esc(r.public_time) + '">' + mdhm(r.public_time) + "</td>" +
        '<td><span class="rec-kind kind-' + r.kind + '">' + esc(KIND_LABEL[r.kind] || r.kind) + "</span></td>" +
        '<td class="rec-title">' + esc(r.title) + "</td>" +
        '<td class="rec-result">' + recResultText(r) + "</td>" +
        "</tr>";
    }).join("");
  }

  /* ---------------- 复算 / 绑定面板 ---------------- */

  function checkListHtml(checks) {
    return '<ul class="check-list">' + checks.map(function (c) {
      return '<li class="' + (c.pass ? "check-ok" : "check-bad") + '">' +
        '<span class="check-icon">' + (c.pass ? "✓" : "✗") + "</span>" +
        "<span><span class='check-name'>" + esc(c.check) + "</span><br>" +
        '<span class="check-detail">' + esc(c.detail) + "</span></span></li>";
    }).join("") + "</ul>";
  }

  function renderVerify() {
    var panel = $("verifyPanel");
    if (!verifyState && !lastBinding) {
      panel.innerHTML = '<p class="muted">点击右上角「独立复算」，将从原始输入规格独立推演结算并逐行比对履约记录；' +
        "保存/恢复后会核验记录绑定的仍是原先输入。当前局面共 " + session.records.length + ' 条记录、输入哈希 ' +
        '<span class="mono">' + esc(session.input_hash.slice(0, 22)) + "…</span></p>";
      return;
    }
    var html = "";
    if (verifyState && verifyState.verify) {
      var rep = verifyState.verify;
      html += '<div class="verify-summary">' +
        (rep.ok ? statusBadge("独立复算通过", "ok") : statusBadge("复算发现差异", "bad")) +
        '<span class="muted">对当前桌面 ' + session.records.length + " 条记录执行独立重放/规格推演（seq=" + session.seq + "）</span></div>";
      html += checkListHtml(rep.checks || []);
      if (!rep.ok && currentKey.indexOf("two_player") === 0) {
        html += '<div class="expect-note warn" style="margin-top:10px">若你手动切换了解约时点（与下拉中规范局面的脚本不同），' +
          "规格推演检查会按该场景原始脚本预期比对；请改用下拉里的「截止前/截止后」规范局面或点「一键跑完」后再复算。</div>";
      }
    }
    if (lastBinding) {
      var b = lastBinding;
      html += '<div class="verify-summary" style="margin-top:14px">' +
        (b.ok ? statusBadge("输入绑定核验通过", "ok") : statusBadge("绑定核验失败", "bad")) +
        "<span>存档格式 negoti-treaty-save v1 · 记录 " + b.record_count + " 条 · 四层绑定校验</span></div>";
      html += checkListHtml(b.checks || []);
      html += '<div class="hash-line">input_hash = ' + esc(b.input_hash) + "</div>";
    }
    panel.innerHTML = html;
  }

  function runVerify() {
    var report;
    try {
      report = E.verifyResult(session.spec, session.result());
    } catch (e) {
      toast("复算异常：" + (e.message || e), "error");
      return;
    }
    verifyState = { verify: report };
    renderVerify();
    toast(report.ok ? "独立复算通过：记录重放、余额守恒与规格推演全部一致" : "复算发现差异，请看面板中的 ✗ 项", report.ok ? "ok" : "error");
  }

  /* ---------------- 保存 / 恢复 ---------------- */

  function envelopeNow() {
    return session.toSaveEnvelope(new Date().toISOString());
  }

  function autosave() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(envelopeNow()));
    } catch (e) { /* file:// 或隐私模式下 localStorage 不可用时静默 */ }
  }

  function saveToLocal() {
    var env = envelopeNow();
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(env));
      localStorage.setItem("negotreaty.save." + currentKey, JSON.stringify(env));
    } catch (e) {
      toast("浏览器存储不可用：" + (e.message || e) + "，请改用「保存局面文件」", "error");
      return;
    }
    lastBinding = E.verifyBinding(env);
    verifyState = { verify: E.verifyResult(session.spec, session.result()) };
    renderVerify();
    toast("已保存到浏览器：" + env.scenario_key + "，" + session.records.length + " 条记录，绑定核验 " +
      (lastBinding.ok ? "通过" : "失败"), lastBinding.ok ? "ok" : "error");
    setStatus("局面已存入浏览器本地存档（key=" + currentKey + "）。");
  }

  function saveToFile() {
    var env = envelopeNow();
    var text = JSON.stringify(env, null, 2);
    var blob = new Blob([text], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "negotreaty-save-" + currentKey + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    lastBinding = E.verifyBinding(env);
    verifyState = { verify: E.verifyResult(session.spec, session.result()) };
    renderVerify();
    toast("局面文件已下载：negotreaty-save-" + currentKey + ".json；绑定核验 " + (lastBinding.ok ? "通过" : "失败"),
      lastBinding.ok ? "ok" : "error");
  }

  function restoreFromEnvelope(env, sourceLabel) {
    var binding = E.verifyBinding(env);
    if (!binding.ok) {
      toast("存档绑定核验失败，拒绝载入：" + (binding.checks || []).filter(function (c) { return !c.pass; }).map(function (c) { return c.check; }).join(","), "error");
      return;
    }
    var restored = E.sessionFromEnvelope(env);
    session = restored;
    currentKey = SPECS[env.scenario_key] ? env.scenario_key : (restored.spec.key || currentKey);
    syncControlDefaults(session.spec);
    $("scenarioSelect").value = currentKey;
    recordFilter = "all";
    var fbtns = document.querySelectorAll("#recordFilters .filter-btn");
    for (var i = 0; i < fbtns.length; i++) fbtns[i].classList.toggle("active", fbtns[i].dataset.filter === "all");
    lastBinding = binding;
    var report = E.verifyResult(session.spec, session.result());
    verifyState = { verify: report };
    renderAll();
    toast("已从" + sourceLabel + "恢复局面：" + env.scenario_title + "；记录 " + binding.record_count +
      " 条与原输入绑定 " + (binding.ok ? "通过" : "失败") + "；复算 " + (report.ok ? "通过" : "未过"),
      binding.ok && report.ok ? "ok" : "error");
    setStatus("恢复完成：履约记录绑定的仍是原先输入 " + binding.input_hash.slice(0, 24) + "…");
  }

  function restoreFromLocal() {
    var text = null;
    try { text = localStorage.getItem(STORE_KEY); } catch (e) { text = null; }
    if (!text) { toast("浏览器中暂无自动存档，请先「保存到浏览器」或用「恢复局面文件」", "error"); return; }
    try {
      restoreFromEnvelope(E.loadEnvelopeJson(text), "浏览器存档");
    } catch (e) {
      toast("浏览器存档无法读取：" + (e.message || e), "error");
    }
  }

  function restoreFromFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var env = E.loadEnvelopeJson(String(reader.result));
        restoreFromEnvelope(env, "文件 " + file.name);
      } catch (e) {
        toast("存档文件无效：" + (e.message || e), "error");
      }
    };
    reader.onerror = function () { toast("文件读取失败", "error"); };
    reader.readAsText(file, "utf-8");
  }

  /* ---------------- Python 权威引擎比对（仅 http 服务下） ---------------- */

  function detectApi() {
    if (location.protocol !== "http:" && location.protocol !== "https:") {
      $("engineBadge").textContent = "本地 JS 引擎 · file:// 双击可运行";
      $("engineBadge").className = "badge badge-muted";
      return;
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 2500);
    fetch("/api/health", { signal: ctrl.signal })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        clearTimeout(timer);
        apiOnline = !!(data && data.ok);
        $("engineBadge").textContent = apiOnline ? "Python 权威服务在线 · 可跨实现比对" : "本地 JS 引擎";
        $("engineBadge").className = "badge " + (apiOnline ? "badge-ok" : "badge-muted");
      })
      .catch(function () {
        clearTimeout(timer);
        apiOnline = false;
        $("engineBadge").textContent = "本地 JS 引擎（Python 服务未启动）";
        $("engineBadge").className = "badge badge-muted";
      });
  }

  function compareWithPython() {
    if (!apiOnline) {
      toast("未检测到 Python 服务：在项目目录运行 `python3 -m negotreaty gui` 后可做跨实现比对；当前 JS 引擎已通过 parity 测试。", "error");
      return;
    }
    var key = currentKey;
    fetch("/api/scenario/" + encodeURIComponent(key))
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        var jsCanonical = E.runSpec(cloneSpec(SPECS[key]));
        var jsSummary = E.summarizeResult(jsCanonical.result());
        var pySummary = data.summary;
        var diff = firstDiff(jsSummary, pySummary);
        var currentSame = deepEqual(E.summarizeResult(session.result()), jsSummary);
        var html = '<div class="verify-summary">' +
          (diff ? statusBadge("JS/Python 结果不一致", "bad") : statusBadge("JS ↔ Python 七场景同构比对一致", "ok")) +
          "<span class='muted'>/api/scenario/" + esc(key) + " · Python 复算 " +
          (data.verification && data.verification.ok ? "PASS" : "FAIL") + "</span></div>";
        if (diff) {
          html += '<div class="shortfall-box">首个差异路径：<code>' + esc(diff.path) + "</code><br>JS=" +
            esc(JSON.stringify(diff.actual).slice(0, 300)) + "<br>Python=" + esc(JSON.stringify(diff.expected).slice(0, 300)) + "</div>";
        } else {
          html += '<ul class="check-list"><li class="check-ok"><span class="check-icon">✓</span><span>' +
            '<span class="check-name">规范化投影深比较</span><br><span class="check-detail">记录 ' +
            jsSummary.records.length + " 条、报告 " + jsSummary.reports.length + " 个、返还 " + jsSummary.reclaims.length +
            " 项、违约 " + jsSummary.breach_count + " 起，逐字段一致</span></span></li>" +
            '<li class="' + (currentSame ? "check-ok" : "check-bad") + '"><span class="check-icon">' + (currentSame ? "✓" : "✗") + "</span><span>" +
            '<span class="check-name">当前桌面局面与规范脚本结果' + (currentSame ? "一致" : "不同") + "</span><br>" +
            '<span class="check-detail">' + (currentSame ? "你当前的操作序列产出与权威规范局面相同。" : "你做了自定义操作（或尚未跑完）；点「一键跑完本局面脚本」后即可对齐。") + "</span></li></ul>";
        }
        verifyState = { verify: E.verifyResult(session.spec, session.result()) };
        renderVerify();
        var panel = $("verifyPanel");
        panel.insertAdjacentHTML("afterbegin", html);
        toast(diff ? "比对发现差异，见复算面板" : "与 Python 权威引擎结果完全一致", diff ? "error" : "ok");
      })
      .catch(function (e) { toast("Python 比对请求失败：" + (e.message || e), "error"); });
  }

  /* ---------------- 事件绑定 ---------------- */

  function buildScenarioSelect() {
    var sel = $("scenarioSelect");
    var groups = new Map();
    SCENARIOS.forEach(function (s) {
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group).push(s);
    });
    sel.innerHTML = Array.from(groups.keys()).map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups.get(g).map(function (s) {
        return '<option value="' + s.key + '">' + esc(s.label) + "</option>";
      }).join("") + "</optgroup>";
    }).join("");
  }

  function bindEvents() {
    $("scenarioSelect").addEventListener("change", function (e) { loadScenario(e.target.value); });
    $("btnReset").addEventListener("click", function () { loadScenario(currentKey); toast("局面已重置为初始状态", "ok"); });
    $("btnRunScript").addEventListener("click", runCanonicalScript);
    $("btnVerify").addEventListener("click", runVerify);
    $("btnSaveLocal").addEventListener("click", saveToLocal);
    $("btnSaveFile").addEventListener("click", saveToFile);
    $("btnRestoreLocal").addEventListener("click", restoreFromLocal);
    $("btnComparePy").addEventListener("click", compareWithPython);
    $("fileRestore").addEventListener("change", function (e) {
      restoreFromFile(e.target.files && e.target.files[0]);
      e.target.value = "";
    });

    $("recordFilters").addEventListener("click", function (e) {
      var btn = e.target.closest(".filter-btn");
      if (!btn) return;
      recordFilter = btn.dataset.filter;
      var btns = document.querySelectorAll("#recordFilters .filter-btn");
      for (var i = 0; i < btns.length; i++) btns[i].classList.toggle("active", btns[i] === btn);
      renderRecords();
    });

    // 操作面板事件委托（按钮 + 分段选择 + 复选框）
    $("actionPanel").addEventListener("click", function (e) {
      var segBtn = e.target.closest("[data-timing]");
      if (segBtn) { noticeUI.timing = segBtn.dataset.timing; renderActions(); return; }
      var modeBtn = e.target.closest("[data-mode]");
      if (modeBtn) { ringUI.mode = modeBtn.dataset.mode; renderActions(); return; }
      var btn = e.target.closest("button[data-act]");
      if (!btn || btn.disabled) return;
      var act = btn.dataset.act;
      if (act === "sign") {
        var t = btn.dataset.treaty, p = btn.dataset.player;
        var a = scriptAction(session.spec, function (x) { return x.action === "sign" && x.treaty === t && x.player === p; });
        var time = a ? a.time : "2026-12-04T09:05:00+08:00";
        runAction(function () { return session.sign(t, p, time); }, playerShort(session.spec, p) + " 已签署 " + t);
      } else if (act === "notice") {
        var tt = btn.dataset.treaty;
        var ntime = noticeUI.timing === "before" ? "2026-12-04T09:20:00+08:00" : "2026-12-04T09:35:00+08:00";
        runAction(function () { return session.deliverTerminationNotice(tt, noticeUI.by, ntime); },
          "解约通知已送达，引擎按 EC-2P-01 裁决受影响结算");
      } else if (act === "settle") {
        var sid = btn.dataset.sid, stime = btn.dataset.time;
        runAction(function () { return session.settle(sid, stime); }, "结算 " + sid + " 已运行");
      } else if (act === "pledge") {
        var cid = btn.dataset.cid;
        var pa = scriptAction(session.spec, function (x) { return x.action === "pledge_collateral" && x.collateral === cid; });
        runAction(function () { return session.pledgeCollateral(cid, pa ? pa.time : "2026-12-04T11:00:00+08:00"); }, "第三方抵押物已质押入托管账户");
      } else if (act === "withdraw") {
        var wid = btn.dataset.cid;
        var wa = scriptAction(session.spec, function (x) { return x.action === "withdraw_collateral" && x.collateral === wid; });
        runAction(function () { return session.withdrawCollateral(wid, wa ? wa.time : "2026-12-04T11:10:00+08:00"); }, "第三方已撤回抵押物，结算栏登记原主收回");
      } else if (act === "ring") {
        var ringId = session.spec.rings[0].id;
        var ra = scriptAction(session.spec, function (x) { return x.action === "run_ring"; });
        var rtime = ra ? ra.time : "2026-12-04T11:05:00+08:00";
        var mode = ringUI.mode, bridge = ringUI.bridge;
        runAction(function () { return session.runRing(ringId, mode, rtime, 1, bridge); },
          "环清算完成（" + (mode === "simultaneous" ? "多方同时清算" : "拆约返还" + (bridge ? "·桥接" : "")) + "）");
      }
    });

    $("actionPanel").addEventListener("change", function (e) {
      if (e.target.id === "noticeBySelect") { noticeUI.by = e.target.value; }
      if (e.target.id === "bridgeCheck") { ringUI.bridge = e.target.checked; }
      if (e.target.id === "shortageCheck") {
        var wantShort = e.target.checked;
        var base = ringUI.mode === "simultaneous" ? "ring_simultaneous" : "ring_split_collateral";
        var key = wantShort ? (ringUI.mode === "simultaneous" ? "ring_shortage_sim" : "ring_shortage_split") : base;
        loadScenario(key);
        toast(wantShort ? "已切换为缺货局面：丙方布匹 2→1" : "已切回正常库存局面", "ok");
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    buildScenarioSelect();
    bindEvents();
    detectApi();
    loadScenario("two_player_after");
    var hasAutosave = false;
    try { hasAutosave = !!localStorage.getItem(STORE_KEY); } catch (e) { hasAutosave = false; }
    if (hasAutosave) {
      setTimeout(function () { toast("检测到浏览器自动存档：可点右上角「恢复浏览器存档」载入上次局面。"); }, 600);
    }
    console.log("[negotreaty] 虚拟桌面已启动，NegoEngine version =", E.version || "?");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
