"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("node:assert/strict");
const E = require("../web/engine.js");

const artifactPath = path.join(__dirname, "..", "output", "policy_comparison.json");
const expected = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

const actual = E.buildPolicyLab();

assert.equal(expected.ok, true, "Python 证据合同应全部通过");
assert.equal(actual.ok, true, "JS buildPolicyLab 应全部通过");
assert.equal(actual.checks.length, 20, "应有 20 项检查");
assert.equal(expected.checks.length, 20, "Python 合同应有 20 项检查");

const failures = [];
for (const c of actual.checks) {
  const py = expected.checks.find((x) => x.check === c.check);
  if (!py) { failures.push(`缺失 Python 检查 ${c.check}`); continue; }
  if (c.pass !== py.pass) failures.push(`pass 不一致 ${c.check}: js=${c.pass} py=${py.pass}`);
  if (c.detail !== py.detail) {
    failures.push(`detail 不一致 ${c.check}\n  JS: ${c.detail}\n  PY: ${py.detail}`);
  }
}
for (const c of expected.checks) {
  if (!actual.checks.some((x) => x.check === c.check)) failures.push(`JS 缺少检查 ${c.check}`);
}

if (failures.length) {
  console.error("=== policy lab check 差异 ===");
  for (const f of failures) console.error(" - " + f);
  process.exit(1);
}

assert.deepStrictEqual(actual, expected, "buildPolicyLab 必须与 output/policy_comparison.json 深相等");

console.log(`[policy-lab] 20/20 检查文案与通过状态逐条一致`);
console.log(`[policy-lab] buildPolicyLab() 与 Python 证据合同深比较一致（schema=${actual.schema}）`);
console.log("JS/Python 政策实验室 parity 通过。");
