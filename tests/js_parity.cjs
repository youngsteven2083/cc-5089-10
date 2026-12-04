/* JS 移植引擎 vs Python 权威引擎产物的跨实现比对。
 * 运行：node tests/js_parity.cjs
 * 前置：先运行 python3 -m negotreaty demo 生成 output/parity_expected.json
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const E = require("../web/engine.js");

const root = path.resolve(__dirname, "..");
const expectedPath = path.join(root, "output", "parity_expected.json");
if (!fs.existsSync(expectedPath)) {
  console.error("缺少 output/parity_expected.json，请先运行：python3 -m negotreaty demo");
  process.exit(2);
}
const expected = JSON.parse(fs.readFileSync(expectedPath, "utf8"));

// 1) SHA-256 与标准向量一致（验证 JS 摘要实现可信）
assert.equal(
  E.sha256Hex(""),
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "SHA-256 空串向量"
);
assert.equal(
  E.sha256Hex("abc"),
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "SHA-256 abc 向量"
);

// 2) 全部规范场景的规范化结果与 Python 产物逐字段深比较
const specs = E.buildCanonicalSpecs();
let compared = 0;
for (const key of Object.keys(expected)) {
  const spec = specs[key];
  assert.ok(spec, `JS 缺少场景 ${key}`);
  const session = E.runSpec(spec);
  const actual = E.summarizeResult(session.result());
  assert.deepEqual(
    actual,
    expected[key],
    `场景 ${key} 的 JS/Python 规范化结果不一致`
  );
  compared += 1;
  console.log(`  [parity] ${key.padEnd(24)} 记录 ${actual.records.length} 条 ` +
    `报告 ${actual.reports.length} 个 复算=${E.verifyResult(spec, session.result()).ok ? "PASS" : "FAIL"}`);
}

// 3) JS 侧独立复算必须全部通过
for (const key of Object.keys(specs)) {
  const session = E.runSpec(specs[key]);
  const report = E.verifyResult(specs[key], session.result());
  assert.ok(report.ok, `JS 独立复算失败：${key} -> ${JSON.stringify(report.checks)}`);
}

// 4) 保存信封 + 恢复 + 绑定核对（JS 路径）
const headline = E.runSpec(specs.two_player_after);
const envelope = E.saveEnvelope(headline, "2026-12-04T12:00:00+08:00");
const text = JSON.stringify(envelope);
const restored = E.sessionFromEnvelope(E.loadEnvelopeJson(text));
assert.deepEqual(restored.records, headline.records, "JS 保存/恢复后记录必须一致");
const binding = E.verifyBinding(envelope);
assert.ok(binding.ok, `JS 绑定核对失败：${JSON.stringify(binding.checks)}`);

console.log(`\nJS/Python parity 通过：${compared} 个场景深比较一致；JS 独立复算、保存恢复绑定全部 PASS。`);
