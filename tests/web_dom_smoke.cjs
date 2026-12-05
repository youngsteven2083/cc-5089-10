/* web/app.js 的无浏览器 DOM 冒烟测试：
 * 用最小 DOM 垫片在 Node vm 中加载 engine.js + app.js（与浏览器经典脚本同路径），
 * 真实触发 init、场景切换、一键跑完、复算、保存/恢复以及操作面板的事件委托。
 * 运行：node tests/web_dom_smoke.cjs
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const engineSrc = fs.readFileSync(path.join(root, "web", "engine.js"), "utf8");
const appSrc = fs.readFileSync(path.join(root, "web", "app.js"), "utf8");

/* ---------------- 最小 DOM 垫片 ---------------- */

function makeEl(id) {
  const el = {
    id: id || "",
    tagName: "DIV",
    style: {},
    dataset: {},
    _listeners: {},
    _qcache: {},
    _children: [],
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    title: "",
    href: "",
    download: "",
    files: null,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    dispatch(type, event) {
      const ev = event || { target: this };
      (this._listeners[type] || []).slice().forEach((fn) => fn(ev));
    },
    querySelector(sel) {
      if (!this._qcache[sel]) this._qcache[sel] = makeEl(sel);
      return this._qcache[sel];
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    insertAdjacentHTML() {},
    appendChild(c) { this._children.push(c); return c; },
    removeChild() {},
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    click() {},
  };
  return el;
}

const registry = {};
const documentMock = {
  readyState: "complete",
  getElementById(id) { return registry[id] || (registry[id] = makeEl(id)); },
  createElement(tag) { return makeEl(tag); },
  addEventListener() {},
  querySelectorAll() { return []; },
};

const store = new Map();
const localStorageMock = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  localStorage: localStorageMock,
  location: { protocol: "file:", href: "file:///workspace/web/index.html" },
  document: documentMock,
  navigator: { userAgent: "node-dom-smoke" },
};
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(engineSrc, sandbox, { filename: "web/engine.js" });
vm.runInContext(appSrc, sandbox, { filename: "web/app.js" });

const $ = (id) => registry[id];
const tbody = (id) => $(id).querySelector("tbody").innerHTML;
const countTr = (html) => (html.match(/<tr>/g) || []).length;

/* 构造一个可被事件委托 closest() 识别的假按钮；attrs 键使用 dataset 短名（act/timing/mode/filter/policy/lab*） */
function fakeTarget(attrs, tag) {
  const target = {
    dataset: attrs || {},
    disabled: false,
    tagName: (tag || "BUTTON").toUpperCase(),
    closest(selector) {
      const wanted = {
        ".filter-btn": "filter",
        "button[data-act]": "act",
        "[data-act]": "act",
        "[data-timing]": "timing",
        "[data-mode]": "mode",
        "[data-policy]": "policy",
        "[data-lab-policy]": "labPolicy",
        "[data-party]": "party",
        "[data-lab-ring]": "labRing",
        "[data-lab-shortage]": "labShortage",
        "[data-lab-act]": "labAct",
      }[selector];
      return wanted && attrs && attrs[wanted] != null ? this : null;
    },
  };
  return target;
}

function clickAction(attrs) {
  registry.actionPanel.dispatch("click", { target: fakeTarget(attrs) });
}
function clickLab(attrs) {
  registry.policyLabBody.dispatch("click", { target: fakeTarget(attrs) });
}
function clickPanelTarget(target) {
  registry.actionPanel.dispatch("click", { target });
}
function clickBtn(id) { registry[id].dispatch("click"); }
function selectScenario(key) {
  const sel = registry.scenarioSelect;
  sel.value = key;
  sel.dispatch("change", { target: sel });
}
function lastRecordSeq(html) {
  const maxId = html.match(/REC-(\d{4})/g) || [];
  return maxId.length ? Math.max(...maxId.map((s) => Number(s.slice(4)))) : 0;
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`  PASS  ${name}`); }
  catch (e) { failures += 1; console.error(`  FAIL  ${name}\n        ${e && e.message ? e.message : e}`); }
}

console.log("[dom-smoke] 1) 初始载入默认双人局（two_player_after）的静态渲染");
check("下拉含全部 8 个局面与分组", () => {
  const html = $("scenarioSelect").innerHTML;
  assert.match(html, /two_player_after/);
  assert.match(html, /two_player_before/);
  assert.match(html, /two_player_extension_renedge/);
  assert.match(html, /ring_shortage_split/);
  assert.match(html, /optgroup/);
});
check("局面描述含动态通知时间句", () => assert.match($("scenarioDesc").innerHTML, /09:35 送达提前解约通知/));
check("操作面板含签署门控与 EC 条款", () => {
  assert.match($("actionPanel").innerHTML, /双方签署交换条件/);
  assert.match($("actionPanel").innerHTML, /EC-2P-01/);
  assert.match($("actionPanel").innerHTML, /截止后 09:35/);
});
check("库存面板渲染四位玩家/账户与初始资产", () => {
  const h = $("inventoryPanel").innerHTML;
  assert.match(h, /甲方·林砚/);
  assert.match(h, /乙方·周珩/);
  assert.match(h, /布匹/);
  assert.match(h, /<span class='a-qty'>2<\/span>/);
});
check("双人可视化含交换流与四锚点时间线", () => {
  const h = $("vizPanel").innerHTML;
  assert.match(h, /diagram-2p/);
  assert.match(h, /09:30/);
  assert.match(h, /10:10/);
  assert.match(h, /──▶/);
});
check("结算栏空态文案", () => {
  assert.match(tbody("deliveredTable"), /尚无实际交割/);
  assert.match(tbody("reclaimTable"), /暂无原主收回/);
});
check("记录表空态与复算引导", () => {
  assert.match(tbody("recordsTable"), /暂无记录/);
  assert.match($("verifyPanel").innerHTML, /独立复算/);
});
check("自动存档已写入 localStorage", () => {
  const env = JSON.parse(localStorageMock.getItem("negotreaty.autosave.v1"));
  assert.equal(env.format, "negotreaty-save");
  assert.equal(env.scenario_key, "two_player_after");
});

console.log("[dom-smoke] 2) 一键跑完默认头条局面 → 记录/结算栏/时间线/复算");
clickBtn("btnRunScript");
check("记录表现 12 条记录且末条为 S2 解约", () => {
  const h = tbody("recordsTable");
  assert.match(h, /REC-0001/);
  assert.match(h, /REC-0012/);
  assert.match(h, /影响 S2|生效于 S2/);
  assert.match(h, /甲方·林砚/);
  assert.match(h, /12-04 09:40/);
});
check("实际交割表 2 行（S1 两腿）", () => assert.equal(countTr(tbody("deliveredTable")), 2));
check("结算栏无返还（双人 after 局面 reclaims=0）", () => assert.match(tbody("reclaimTable"), /暂无原主收回/));
check("报告卡片含 S1 已执行与 S2 解约生效", () => {
  const h = $("reportCards").innerHTML;
  assert.match(h, /S1/);
  assert.match(h, /已执行交割/);
  assert.match(h, /解约生效结算/);
});
check("时间线 S2 锚点标注通知 09:35 影响本结算", () => {
  const h = $("vizPanel").innerHTML;
  assert.match(h, /通知 09:35 影响本结算/);
  assert.match(h, /受影响结算 = <strong>S2<\/strong>/);
});
check("库存反映画面实际变化（A 粮食 2、布 0；B 布 2、粮 0）", () => {
  const h = $("inventoryPanel").innerHTML;
  assert.match(h, /粮食<\/span><span class='a-qty'>2<\/span>/);
  assert.match(h, /布匹<\/span><span class='a-qty'>0<\/span>/);
});
clickBtn("btnVerify");
check("独立复算面板全部通过", () => {
  const h = $("verifyPanel").innerHTML;
  assert.match(h, /独立复算通过/);
  assert.match(h, /termination_affected_settlement/);
  assert.match(h, /check-ok/);
  assert.ok(!/check-bad/.test(h));
});

console.log("[dom-smoke] 3) 保存到浏览器 → 恢复 → 绑定核验");
clickBtn("btnSaveLocal");
check("保存后绑定核验通过并显示 input_hash", () => {
  const h = $("verifyPanel").innerHTML;
  assert.match(h, /输入绑定核验通过/);
  assert.match(h, /envelope_input_hash/);
  assert.match(h, /records_input_binding/);
  assert.match(h, /record_digest_chain/);
  assert.match(h, /record_seq_contiguous/);
});
clickBtn("btnRestoreLocal");
check("恢复提示成功且记录仍为 12 条、绑定通过", () => {
  assert.match($("toast").textContent, /已从浏览器存档恢复/);
  assert.match($("verifyPanel").innerHTML, /输入绑定核验通过/);
  assert.match(tbody("recordsTable"), /REC-0012/);
});

console.log("[dom-smoke] 4) 七个规范局面逐一切换 + 一键跑完 + 复算");
const expect = {
  two_player_before: { records: 11, deliveredRows: 0, reclaimEmpty: true, must: [/影响本次 S1|受影响结算 = <strong>S1<\/strong>/, /会话关闭/] },
  ring_simultaneous: { records: 8, deliveredRows: 6, reclaimEmpty: true, must: [/<svg class="ring-svg"/, /RC1/, /最小环库存核对通过/, /多方同时清算完成/] },
  ring_split_collateral: { records: 11, deliveredRows: 6, reclaimRows: 1, must: [/拆约返还清算完成/, /第三方撤回抵押物/, /RCL-001/] },
  ring_split_deadlock: { records: 3, deliveredRows: 0, reclaimEmpty: true, must: [/循环死锁（无违约）/, /结构循环死锁/, /死锁未启动/] },
  ring_shortage_sim: { records: 4, deliveredRows: 0, reclaimEmpty: true, must: [/rejected_shortage|整环拒绝/, /RC2/, /缺货/, /第 1 轮/] },
  ring_shortage_split: { records: 9, deliveredRows: 2, reclaimRows: 2, must: [/rolled_back|失败回滚/, /RCL-001/, /RCL-002/, /全额回滚|逆序冲销/] },
};
for (const key of Object.keys(expect)) {
  selectScenario(key);
  clickBtn("btnRunScript");
  clickBtn("btnVerify");
  const e = expect[key];
  check(`${key} 记录数=${e.records} 且复算 PASS`, () => {
    const recHtml = tbody("recordsTable");
    const maxId = recHtml.match(/REC-(\d{4})/g) || [];
    assert.ok(maxId.length > 0);
    const lastSeq = Math.max(...maxId.map((s) => Number(s.slice(4))));
    assert.equal(lastSeq, e.records, `${key} 末条记录序号 ${lastSeq} != ${e.records}`);
    assert.match($("verifyPanel").innerHTML, /独立复算通过/);
  });
  check(`${key} 交割表行数=${e.deliveredRows}`, () => {
    assert.equal(countTr(tbody("deliveredTable")), e.deliveredRows);
  });
  check(`${key} 返还表`, () => {
    const rh = tbody("reclaimTable");
    if (e.reclaimEmpty) assert.match(rh, /暂无原主收回/);
    else assert.equal(countTr(rh), e.reclaimRows);
  });
  e.must.forEach((re) => check(`${key} 渲染包含 ${re}`, () => {
    const hay = $("actionPanel").innerHTML + $("vizPanel").innerHTML + $("reportCards").innerHTML +
      tbody("recordsTable") + tbody("reclaimTable");
    assert.match(hay, re);
  }));
}

console.log("[dom-smoke] 5) 操作面板事件委托：双人签署门控（只签甲方时结算被拦截）");
selectScenario("two_player_before");
clickAction({ act: "sign", treaty: "T1", player: "A" });
clickAction({ act: "settle", sid: "S1", time: "2026-12-04T09:40:00+08:00" });
check("未共同承诺 → S1 被门控拦截且零交割", () => {
  assert.match($("reportCards").innerHTML, /拦截：未获双方共同承诺/);
  assert.match(tbody("deliveredTable"), /尚无实际交割/);
  assert.match(tbody("recordsTable"), /未经双方共同承诺，合同不执行/);
});
clickAction({ act: "sign", treaty: "T1", player: "B" });
check("乙方补签后出现共同承诺记录", () => assert.match(tbody("recordsTable"), /获双方共同承诺/));
clickAction({ act: "notice", treaty: "T1" });
check("截止前时点通知裁决影响 S1", () => {
  assert.match(tbody("recordsTable"), /影响 S1/);
  assert.match($("actionPanel").innerHTML, /NTC-001/);
});
clickAction({ act: "settle", sid: "S1", time: "2026-12-04T09:40:00+08:00" });
check("S1 按解约处理、零交割并出现解约记录", () => {
  assert.match($("reportCards").innerHTML, /解约生效结算/);
  assert.match(tbody("recordsTable"), /提前解约生效于 S1/);
  assert.equal(countTr(tbody("deliveredTable")), 0);
});

console.log("[dom-smoke] 6) 操作面板事件委托：环场景 质押→拆约清算→第三方撤回（交互路径）");
selectScenario("ring_split_collateral");
clickAction({ act: "pledge", cid: "COL1" });
check("质押后按钮变为已质押、库存托管账户有筹码", () => {
  assert.match($("actionPanel").innerHTML, /✓ 已质押入托管/);
  assert.match($("inventoryPanel").innerHTML, /ESCROW_D/);
});
// 模式分段切换到 simultaneous 再切回 split_return（验证 seg 委托与 ringUI 状态）
clickPanelTarget(fakeTarget({ mode: "simultaneous" }));
check("模式分段点击后 active 态切换", () => assert.match($("actionPanel").innerHTML, /data-mode="simultaneous" class="active"/));
clickPanelTarget(fakeTarget({ mode: "split_return" }));
clickAction({ act: "ring" });
check("交互拆约清算产出 6 腿交割与成功报告", () => {
  assert.equal(countTr(tbody("deliveredTable")), 6);
  assert.match($("reportCards").innerHTML, /拆约返还清算完成/);
  const svg = $("vizPanel").innerHTML;
  assert.equal((svg.match(/class="edge-path"/g) || []).length, 7); // 6 条环腿 + 1 条抵押物流
  assert.match(svg, /marker-end="url\(#arr-chip\)"/);
});
clickAction({ act: "withdraw", cid: "COL1" });
check("第三方撤回后结算栏出现 RCL-001 筹码 D→D", () => {
  const rh = tbody("reclaimTable");
  assert.equal(countTr(rh), 1);
  assert.match(rh, /RCL-001/);
  assert.match(rh, /collateral_withdrawal/);
  assert.match($("actionPanel").innerHTML, /抵押物已由原主 D 收回/);
});
clickBtn("btnVerify");
check("交互路径复算通过（与规范脚本同参数同序）", () => assert.match($("verifyPanel").innerHTML, /独立复算通过/));

console.log("[dom-smoke] 7) 记录筛选按钮委托");
const filterBtn = {
  dataset: { filter: "breach" },
  closest(sel) { return sel === ".filter-btn" ? this : null; },
};
// 当前是 ring_split_collateral（无违约），切到缺货场景再筛 breach
selectScenario("ring_shortage_split");
clickBtn("btnRunScript");
registry.recordFilters.dispatch("click", { target: filterBtn });
check("违约筛选只显示 breach 行（C 当轮）", () => {
  const h = tbody("recordsTable");
  assert.match(h, /kind-breach/);
  assert.match(h, /丙方·陈渡|丙方/);
  assert.match(h, /第 1 轮/);
  assert.doesNotMatch(h, /kind-sign/);
});

console.log("[dom-smoke] 8) 政策实验室：验收局 P1/P2 同局切换、分方凭据判定、环实测器与 parity 核对");
const LAB_KEY = "two_player_extension_renedge";
selectScenario(LAB_KEY);
check("验收局载入：实验室合同头部渲染 schema 与 20/20、20 个 lc-ok、P1 默认 active", () => {
  assert.match($("scenarioSelect").value || "", /two_player_extension_renedge/);
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /negotreaty-policy-comparison\/v1/);
  assert.match(h, /证据合同 20\/20 通过/);
  assert.equal((h.match(/class="lc-ok"/g) || []).length, 20);
  assert.match(h, /data-lab-policy="P1" class="active"/);
  assert.match(h, /data-lab-policy="P2"/);
});

clickBtn("btnRunScript");
check("P1 一键跑完：末条 REC-0017（17 条），含公共/乙方私有凭据、14:10 生效、2 条 stage_deferred", () => {
  const h = tbody("recordsTable");
  assert.equal(lastRecordSeq(h), 17);
  assert.match(h, /XCR-001-PUB/);
  assert.match(h, /XCR-003-PRV-B/);
  assert.match(h, /12-04 14:10/);
  assert.equal((h.match(/kind-stage_deferred/g) || []).length, 2);
  assert.doesNotMatch(h, /kind-escrow_refund/);
  assert.match($("actionPanel").innerHTML, /data-policy="confirm_net_adjacent" class="active"/);
  assert.match($("actionPanel").innerHTML, /13:55/);
});
clickBtn("btnVerify");
check("P1 独立复算通过且无 check-bad", () => {
  const h = $("verifyPanel").innerHTML;
  assert.match(h, /独立复算通过/);
  assert.ok(!/check-bad/.test(h));
});

registry.recordFilters.dispatch("click", { target: fakeTarget({ filter: "policy" }) });
check("「政策/凭据」筛选只留同意/阶段跳过/凭据行，无交割行", () => {
  const h = tbody("recordsTable");
  assert.match(h, /kind-extension_consent/);
  assert.match(h, /kind-stage_deferred/);
  assert.match(h, /kind-exit_credential/);
  assert.doesNotMatch(h, /kind-delivery/);
  assert.doesNotMatch(h, /kind-sign/);
});
registry.recordFilters.dispatch("click", { target: fakeTarget({ filter: "all" }) });

clickLab({ labPolicy: "P2" });
check("实验室切 P2：重跑末条 REC-0020（20 条），2 缴存 + 2 退款、13:55 托管原路退回", () => {
  const h = tbody("recordsTable");
  assert.equal(lastRecordSeq(h), 20);
  assert.equal((h.match(/kind-escrow_deposit/g) || []).length, 2);
  assert.equal((h.match(/kind-escrow_refund/g) || []).length, 2);
  assert.match(h, /托管原路退回/);
  assert.match(h, /12-04 13:55/);
  assert.match($("policyLabBody").innerHTML, /data-lab-policy="P2" class="active"/);
});
check("P2 库存面板出现运行开立的 ESCROW_TE2 托管账户", () => {
  assert.match($("inventoryPanel").innerHTML, /ESCROW_TE2/);
});
check("P2 返还表恰 2 行：RCL-001/RCL-002，来源 staged_escrow_refund", () => {
  const rh = tbody("reclaimTable");
  assert.equal(countTr(rh), 2);
  assert.match(rh, /RCL-001/);
  assert.match(rh, /RCL-002/);
  assert.match(rh, /staged_escrow_refund/);
});
check("P2 报告卡含 S3 skipped_early_refund_exit 即时退场文案", () => {
  assert.match($("reportCards").innerHTML, /跳过：P2 已通知即时解约退款/);
  assert.match($("reportCards").innerHTML, /P2 已于 12-04 13:55 即时退场/);
});

clickLab({ party: "B" });
check("B 视角判定 P2：实际退还 {'chip': 1}，锁定 A 的私有回执 XCR-002-PRV-A", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /判定 P2 · staged_escrow_refund/);
  assert.match(h, /实际退还筹码：<\/strong><code>\{&#39;chip&#39;: 1\}<\/code>/);
  assert.match(h, /被锁定的对方私有回执：<\/strong><code[^>]*>XCR-002-PRV-A（可见于 A）/);
  assert.match(h, /cred-card cred-locked/);
});
clickLab({ party: "A" });
check("A 视角判定 P2：实际退还 {'silk': 1}，锁定 B 的私有回执 XCR-003-PRV-B", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /实际退还筹码：<\/strong><code>\{&#39;silk&#39;: 1\}<\/code>/);
  assert.match(h, /被锁定的对方私有回执：<\/strong><code[^>]*>XCR-003-PRV-B（可见于 B）/);
});

clickLab({ labPolicy: "P1" });
check("实验室切回 P1：记录恢复 17 条、无退款行、P1 分段重新 active", () => {
  assert.equal(lastRecordSeq(tbody("recordsTable")), 17);
  assert.doesNotMatch(tbody("recordsTable"), /kind-escrow_refund/);
  assert.match($("policyLabBody").innerHTML, /data-lab-policy="P1" class="active"/);
});

clickLab({ labRing: "net" });
check("环实测器 net（正常）：显示同时净额交割完成（净腿过账）", () => {
  assert.match($("policyLabBody").innerHTML, /同时净额交割完成（净腿过账）/);
});
clickLab({ labRing: "escrow" });
check("环实测器 escrow（正常）：显示托管释放完成与 ESCROW_RUN_01 终态", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /托管释放交割完成（缴存→释放）/);
  assert.match(h, /ESCROW_RUN_01/);
  assert.match(h, /\{&#39;grain&#39;: 0, &#39;silk&#39;: 0, &#39;cloth&#39;: 0\}/);
});
clickLab({ labShortage: "1" });
check("缺货开关 + escrow：RC2 需2/有1/缺1，transferred 全 0，zero_half_ok=true，2 缴存 2 退回", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /当前 部分失约/);
  assert.match(h, /缺货拒绝：已缴存全部原路退回/);
  assert.match(h, /失败合同 <strong>RC2/);
  assert.match(h, /需 2 \/ 有 1 \/ 缺 1/);
  assert.match(h, /transferred_qty=0，transferred_legs=0/);
  assert.match(h, /zero_half_ok=true/);
});
clickLab({ labRing: "net" });
check("缺货开关 + net：RC2 整环拒绝零转移", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /整环拒绝：一方缺货，零转移/);
  assert.match(h, /RC2/);
  assert.match(h, /transferred_qty=0，transferred_legs=0/);
});
clickLab({ labShortage: "1" });
check("缺货开关再次点击切回正常态", () => {
  assert.match($("policyLabBody").innerHTML, /当前 正常/);
});

clickLab({ labAct: "pycheck" });
check("file:// 垫片无 fetch：Python 核对走 parity 锁定文案并渲染 crosscheck-ok", () => {
  const h = $("policyLabBody").innerHTML;
  assert.match(h, /policy_lab_parity\.cjs/);
  assert.match(h, /crosscheck-ok/);
});

clickAction({ policy: "staged_escrow_refund" });
check("操作面板政策分段用完整画像 id 切 P2：20 条且按钮 active", () => {
  assert.equal(lastRecordSeq(tbody("recordsTable")), 20);
  assert.match($("actionPanel").innerHTML, /data-policy="staged_escrow_refund" class="active"/);
  assert.match($("policyLabBody").innerHTML, /data-lab-policy="P2" class="active"/);
});
clickAction({ policy: "confirm_net_adjacent" });
check("操作面板切回 P1：17 条且按钮 active（恢复默认候选）", () => {
  assert.equal(lastRecordSeq(tbody("recordsTable")), 17);
  assert.match($("actionPanel").innerHTML, /data-policy="confirm_net_adjacent" class="active"/);
});

console.log("\n[dom-smoke] 结果：" + (failures === 0 ? "全部通过" : failures + " 项失败"));
process.exit(failures === 0 ? 0 : 1);
