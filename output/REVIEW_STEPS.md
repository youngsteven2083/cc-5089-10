# 协商条约 · 复核步骤与判定依据（REVIEW_STEPS）

本文件面向验收/复核人，说明：练习场景的输入出处、政策选择所用的判定条件、
一键复核命令与实测数字、虚拟桌面的人工走查路径，以及当前环境的验证边界。

所有结论均来自仓库内固定构造的局面与真实引擎运行；**不使用任何外部数据、
网络行情或人工填写的结果**。Python 权威引擎（`negotreaty/`，纯标准库）
与浏览器端移植（`web/engine.js`，经典脚本 UMD）共享同一套规格与字段合同，
由自动化 parity 测试逐字段锁定。

---

## 1. 结论摘要（实测规则选择）

| 决策点 | 实测选择 | 关键证据 |
|---|---|---|
| 循环条约（三环均可履行）的清算实现 | **同时净额 `net`（3 条净腿）** | 正常环三种实现终态余额完全相同；simultaneous 过账 6 腿、escrow 缴存+释放共 6 次过账并开立托管账户，net 仅 3 次过账 |
| 循环条约中一方部分缺货（RC2 布需 2 有 1） | **批次前原子拒绝（simultaneous/net）；已缴存则托管全额原路退回（escrow）** | 三种模式均 `RC2` 失败、`transferred_qty=0 / transferred_legs=0`、`zero_half_ok=true`；escrow 短缺行 2 缴存 / 2 退款 |
| 延长反悔验收局 `two_player_extension_renedge` 的默认规程 | **P2 `staged_escrow_refund`（阶段可撤销托管 + 通知即退）** | P2 13:55 即时生效并退回丝绸×1、筹码×1（RCL-001/RCL-002）；P1 按相邻截止规则推迟到 S3 14:10 生效，延迟 **75 分钟**；两规程终态余额完全相同 |
| 既有双人提前解约局 `two_player_after`（EC-2P-01） | **保留为桌面默认入口与留存对照，legacy 语义不变** | 启动桌面即载入该局面；09:35 通知晚于 S1 截止 09:30 → 影响 S2 @10:10；12 条记录、S1 两腿正常交割、S2 零交割解约 |

选择的正式记录在 `output/policy_comparison.json`：
`rule_choice.default_profile = "staged_escrow_refund"`，
`rule_choice.ring_cyclic_feasible.choose = "net"`，
`rule_choice.ring_partial_default.choose = "atomic_reject_or_escrow_refund"`；
代码常量见 `negotreaty/policy.py:DEFAULT_COMPARISON_PROFILE`。

> 分层说明：验收固定局的**规格基线画像**是 P1（`spec.default_policy =
> "confirm_net_adjacent"`），因此 CLI / HTTP / 桌面在不带切换参数时沿同一条
> 解析链先跑 P1（17 条记录）；依据实测记录选出的**验收默认项**是 P2，
> 在桌面「局面操作 ⓪ 政策画像开关」或「政策实验室」P1/P2 分段一键切换，
> CLI 用 `--policy staged_escrow_refund`、HTTP 用 `?policy=...`。
> 桌面启动的第一入口仍是留存对照局 `two_player_after`。

---

## 2. 一键复核（推荐按序执行）

仓库根目录 `/workspace` 下：

```bash
bash run.sh
```

`run.sh` 为 `set -euo pipefail` 五阶段，任一失败即非零退出：

1. **Python 单元测试**：`python3 -m unittest discover -s tests -t .`
   —— 50 项（`tests/test_engine.py` 15 项 + `tests/test_policy.py` 35 项），
   期望 `Ran 50 tests ... OK`。
2. **Python 权威 demo**：`python3 -m negotreaty demo`
   —— 跑 8 个规范局面、独立复算、保存/恢复绑定、政策实验室，
   重写 `output/` 全部证据产物；需求清单 `output/checklist.json`
   共 **22 条全部 pass**；政策实验室 **20/20** 检查通过。
3. **JS↔Python 八局面 parity**：`node tests/js_parity.cjs`
   —— 8 个场景规范化结果 `assert.deepEqual` 一致（记录数
   12/11/17/8/11/3/4/9），SHA-256 向量、保存信封、恢复与绑定核验通过。
4. **政策实验室合同 parity**：`node tests/policy_lab_parity.cjs`
   —— `web/engine.js` 的 `buildPolicyLab()` 与
   `output/policy_comparison.json`（Python `build_policy_comparison()` 产物）
   **整对象 `deepStrictEqual`**，20 条检查文案逐条一致。
5. **无浏览器 DOM 冒烟**：`node tests/web_dom_smoke.cjs`
   —— Node `vm` + 最小 DOM 垫片加载与浏览器同路径的 `engine.js`/`app.js`，
   8 组共 **84 个 PASS 断言、0 FAIL**，覆盖初始化、一键跑完、复算、
   保存/恢复、7 局面切换、操作面板事件委托、筛选，以及第 8 组政策实验室
   全部交互（P1/P2 切换、A/B 分方判定、环探索器、Python 核对降级文案、
   操作面板完整画像 id 切换）。

本次整理时以上命令均实际运行通过，`bash run.sh` 退出码 0。

单独重跑政策实验室产物（确定性）：

```bash
python3 -m negotreaty policy-lab          # 重写 output/policy_comparison.json，打印 20/20
node tests/policy_lab_parity.cjs          # JS 镜像对该产物深比较
```

---

## 3. 练习场景的输入出处（input provenance）

**全部练习场景均为仓库内置 builder 与代码常量构造，无外部数据、无网络输入、
无手工篡改的结果文件。** 每个新规格自带 `input_provenance` 字段注明 builder。

### 3.1 桌面默认入口（留存对照）

- builder：`negotreaty/scenarios.py:build_two_player_spec(timing="after")`，
  注册键 `two_player_after`（EC-2P-01，条款常量 `EC_CLAUSE`）。
- 固定条件：2026-12-04；S1 截止 09:30 / 结算 09:40；A 09:05、B 09:06
  签署 T1（另有 T2 签署 09:07/09:08）；S1 两腿 cloth×2（A→B）、
  grain×2（B→A）；A 于 **09:35** 送达提前解约通知
  （晚于 S1 截止 09:30），按 EC-2P-01
  `first_settlement_with_cutoff_at_or_after_notice` 顺延到相邻 S2
  （截止 **10:00** / 结算 **10:10**）。
- 初值：A `{cloth:2, silk:1}`，B `{grain:2, chip:1}`。
- 该局面走 `legacy` 画像，语义与初始提交的 7 个旧局面保持一致
  （`tests/test_engine.py` 与 `js_parity` 锁定）。

### 3.2 验收固定局 `two_player_extension_renedge`

- builder：`negotreaty/scenarios.py:build_extension_renedge_spec()`
  （`spec_version="1.1"`，`default_policy="confirm_net_adjacent"`）。
- 条款：TE1 沿用 **EC-2P-01**；TE2（`extension_of="TE1"`）使用
  **EC-EXT-02**（`EXT_CLAUSE`），条款文本明确写出两种规程的不同处理与
  两类凭据要求。
- 固定时间线（9 个脚本动作，P1/P2 共用同一 spec、同一 `input_hash`）：

| 锚点 | 时点（+08:00） | 动作 |
|---|---|---|
| TE1 签署 A / B | 09:05 / 09:06 | sign |
| S1 结算（TE1 交割） | 截止 09:30 / 结算 **09:40** | settle S1：cloth×2、grain×2 真实交割 |
| 延长同意 A | **13:40** | extension_consent TE2/A |
| 延长同意 B | **13:45** | extension_consent TE2/B |
| 阶段动作 A | **13:50** | P2：A 缴存 silk×1 入 `ESCROW_TE2`；P1：记 `stage_deferred(applied=false)` |
| 阶段动作 B | **13:51** | P2：B 缴存 chip×1 入 `ESCROW_TE2`；P1：记 `stage_deferred(applied=false)` |
| B 反悔通知 | **13:55** | terminate_notice TE2/by B/reason=`extension_renedge` |
| S3 结算 | 截止 **14:00** / 结算 **14:10** | settle S3（TE2） |

- TE2 交换标的：TE2-L1 silk×1（A→B）、TE2-L2 chip×1（B→A）。
- 初值同 3.1；两种规程跑完的**最终玩家余额相同**：
  A `{cloth:0, silk:1, grain:2}`，B `{grain:0, chip:1, cloth:2}`
  （S1 换讫；TE2 资源在 P2 下原路退回、在 P1 下从未移动）。

### 3.3 环形世界（循环条约 + 部分缺货）

- builder：`negotreaty/scenarios.py:build_ring_world_spec(shortage: bool)`；
  环定义 `_ring_def()`（R1，拆约顺序 `["RC1","RC2","RC3"]`），
  抵押定义 `_collateral_def()`（COL1：D 的 chip×2，11:00 质押入
  `ESCROW_D`）。
- 固定初值：A silk×2、B grain×2、C **cloth×2（正常）/ cloth×1（缺货）**、
  D chip×2；COL1 于 11:00 质押；R1 于 **11:05** 运行第 1 轮。
- 环合同毛腿：RC1（A→B chip×2；B→A grain×2）、
  RC2（B→C chip×2；C→B cloth×2）、
  RC3（C→A chip×2；A→C silk×2）。
  净额抵消筹码循环后只剩 3 条净腿：RC2 cloth C→B×2、
  RC1 grain B→A×2、RC3 silk A→C×2。
- 缺货情形下失败合同固定为 **RC2**（cloth 需 2 / 有 1 / 缺 1）。

### 3.4 证据合同与跨语言镜像

- Python 唯一证据合同：`negotreaty/policy_lab.py:build_policy_comparison()`
  （22 个扩展局字段 × P1/P2、8 锚点、6 行环矩阵、判定规则、20 项检查、
  规则选择），由 `python3 -m negotreaty demo` / `policy-lab` 写入
  `output/policy_comparison.json`。
- JS 逐字段镜像：`web/engine.js:buildPolicyLab()`（含 `pyRepr`/`pyLike`
  以复现 Python `dict` repr 文案，如
  `A returned={'silk': 1}；B returned={'chip': 1}；refund_records=2`）。
- 记录与信封的防篡改链使用确定性 canonical JSON
  （`sort_keys=True, ensure_ascii=False, separators=(",",":")`）与
  `sha256:` 摘要；输入哈希 P1/P2 相同（同一规格）。

---

## 4. 本结果使用的判定条件（judgment rules）

证据合同 `judgment_rules` 列出规则编号与双重证据要求；复核时按以下条件判定：

1. **生效点裁决（相邻截止规则）**
   `effective_settlement = first settlement with cutoff_time >= notice_time`。
   - P1：通知 13:55 时 S3 截止 14:00 ≥ 13:55 → 解约在 S3 结算时点
     **14:10** 生效，依据串 `adjacent_settlement_cutoff_rule`；
     生效前无任何资源移动（0 缴存、0 退款、2 条 `stage_deferred`）。
   - P2：画像 `termination=escrow_refund_immediate`，通知送达时点
     **13:55** 即生效，依据串 `escrow_refund_immediate`；S3 @14:10
     只产生 `skipped_early_refund_exit` 报告（带 `early_exit_at=13:55`）
     与一条 `session_closed`。
   - 延迟量化：`effective_point_delay_minutes = 75`。

2. **规程判定必须同时使用「可见文字」与「实际退还的筹码」双重证据**
   （`classify_termination_procedure(player)`，规则标识
   `visible_text_and_actual_returned_chips`）：
   - 文字证据：该玩家可见记录中 `termination.effective_basis`、
     `exit_credential.procedure`、`extension_consent.policy_id` 等；
   - 实物证据：该玩家可见的 `escrow_refund` 行（接收方=本人）汇总出的
     `returned_chips` 与 `returned_lines`，以及重开后的 `balance_after`。
   - 实测：P2 下 A 判定 `returned_chips={'silk': 1}`（1 条退回行），
     B 为 `{'chip': 1}`；P1 下双方均为 `{}`、0 条退回行。
   - 仅看文字或仅看余额都不足以区分（两规程终态余额相同），必须双证据。

3. **不对称解约凭据与分方记录重开**
   - `XCR-001-PUB`：`visibility=public`、`visible_to=["A","B"]`、
     scope `joint_exit_certificate`（公共联合凭据）；
   - `XCR-002-PRV-A`：`private`、仅 `["A"]` 可见、scope `party_receipt`；
   - `XCR-003-PRV-B`：`private`、仅 `["B"]` 可见。
   - `partyRecordView(player)` 重开该玩家交易记录；对方私有凭据以
     `locked_credentials` 占位（UI 渲染 `cred-locked` 锁定卡片与
     「🔒 对当前方锁定，仅显示占位」）。实测 A 视角锁定 XCR-003-PRV-B，
     B 视角锁定 XCR-002-PRV-A（P1/P2 均各 1 份锁定）。

4. **失败合同零半份资源**
   任何失败/拒绝合同必须 `transferred_qty == 0` 且
   `transferred_legs == 0`（不得因部分库存而交付半份）。环缺货 RC2
   短缺口径 `{asset:"cloth", required:2, available:1, missing:1}`；
   六个环矩阵行 `zero_half_ok=true`，失败合同 id 均为 `["RC2"]`。

5. **守恒与独立重放审计**（`negotreaty/verify.py:audit_records`）
   四项全过：`replay_ok`（按记录独立重放账本无错误）、`non_negative`
   （无负库存步数）、`balance_match_measured`（重放终态=实测余额）、
   `all_conserved`（资产守恒，含托管账户）；外加 `verify_result`
   独立复算 `ok=true`。P1/P2 扩展局与六个环行全部通过。

6. **同条件对照原则**
   P1/P2 使用同一 spec、同一 `input_hash`、同一 9 动作脚本与固定时点；
   环矩阵六行使用同一 `build_ring_world_spec(shortage)` 世界与同一
   COL1/R1 时点；差异只允许来自画像/清算模式本身，代价由同一份履约
   记录（记录条数、过账数、托管账户、退款行、凭据时点）解释。

---

## 5. 实测结果（本次运行的数字）

### 5.1 验收局 P1 vs P2（同一固定局）

| 指标 | P1 `confirm_net_adjacent` | P2 `staged_escrow_refund` |
|---|---|---|
| 履约记录总数 | **17**（末条 REC-0017） | **20**（末条 REC-0020） |
| 记录种类 | sign×2、commit×2、extension_consent×2、stage_deferred×2、delivery×2、settlement×2、termination_notice×1、termination×1、exit_credential×3 | 同左，但 stage_deferred 0；escrow_deposit×2、escrow_refund×2、session_closed×1 各新增 |
| 解约生效点 / 依据 | **14:10** / `adjacent_settlement_cutoff_rule`（REC-0014） | **13:55** / `escrow_refund_immediate`（REC-0015） |
| 阶段动作 | REC-0010@13:50、REC-0011@13:51 均 `applied=false` | REC-0010 silk×1→`ESCROW_TE2`（A）；REC-0011 chip×1→`ESCROW_TE2`（B） |
| 通知前/通知时实际退回 | 0 笔 | REC-0013 silk×1→A（冲销 REC-0010）、REC-0014 chip×1→B（冲销 REC-0011），均 @13:55 |
| 原主收回清单 | 无 | **RCL-001 silk×1（原主 A，source=`staged_escrow_refund`，关联 REC-0013）**；**RCL-002 chip×1（原主 B，关联 REC-0014）** |
| S3 报告 | `termination_settlement`，0 交割 | `skipped_early_refund_exit`，`early_exit_at=13:55`，0 交割 |
| 凭据 | 3 份，生效 14:10 | 3 份，生效 13:55；id/可见性相同 |
| A/B 规程判定 | 双方均 P1；`returned_chips={}`；各锁对方私有回执 | 双方均 P2；A `{'silk':1}`、B `{'chip':1}`；各锁对方私有回执 |
| 审计 / 独立复算 | PASS / PASS | PASS / PASS |
| 最终余额 | A 布0/丝1/粮2；B 粮0/筹1/布2 | 完全相同；`ESCROW_TE2` 终态全 0 |

### 5.2 环矩阵六行（`output/policy_comparison.json:ring_matrix`）

| 缺货 | 模式 | status | 交割 | 缴存 | 退回 | 失败合同 | 零半份 | 审计 |
|---|---|---|---|---|---|---|---|---|
| 正常 | simultaneous | `settled_simultaneous` | 6 | 0 | 0 | — | ✓ | ✓ |
| 正常 | net | `settled_net` | **3** | 0 | 0 | — | ✓ | ✓ |
| 正常 | escrow | `settled_escrow` | 3 | 3 | 0 | —（`ESCROW_RUN_01` 终态 grain0/silk0/cloth0） | ✓ | ✓ |
| 缺货 | simultaneous | `rejected_shortage` | 0 | 0 | 0 | RC2（0/0） | ✓ | ✓ |
| 缺货 | net | `rejected_shortage` | 0 | 0 | 0 | RC2（0/0） | ✓ | ✓ |
| 缺货 | escrow | `rejected_escrow_refunded` | 0 | **2** | **2** | RC2（0/0）；托管终态 `{grain:0,silk:0}` | ✓ | ✓ |

正常三模式归一化终态均为
`{A:{grain:2}, B:{cloth:2}, C:{silk:2}}`（D 抵押 chip×2 经 COL1 质押/
撤回路径处理，不出现在环交付净结果中）。

### 5.3 自动化与在线验证（本次实际执行）

- `python3 -m unittest discover -s tests -t .` → **Ran 50 tests OK**。
- `python3 -m negotreaty demo` → `output/checklist.json` **22/22 pass**；
  `output/policy_comparison.json` **20/20 pass**。
- `node tests/js_parity.cjs` → 8 场景深比较一致、独立复算全 PASS、
  保存恢复绑定 PASS。
- `node tests/policy_lab_parity.cjs` →
  `buildPolicyLab()` 与 Python 证据合同深相等。
- `node tests/web_dom_smoke.cjs` → 8 组、**84 PASS / 0 FAIL**。
- 实启 `python3 -m negotreaty serve --host 127.0.0.1 --port 8791` 后 curl：
  `/api/health` 200；`/api/specs` 返回 8 键含
  `two_player_extension_renedge`；`/api/policy-lab` 返回 `ok=true 20/20
  default=staged_escrow_refund`；无参验收局返回
  `policy=confirm_net_adjacent records=17 verify=true`；
  `?policy=staged_escrow_refund` 返回 `policy=staged_escrow_refund
  records=20 verify=true` 且 S3=`skipped_early_refund_exit
  2026-12-04T13:55:00+08:00`；`/`、`/app.js`、`/engine.js`、
  `/styles.css` 均 HTTP 200；未知 policy 返回 **HTTP 400** 与中文错误。
  验证后已停止服务进程。

---

## 6. 虚拟桌面人工走查路径（有浏览器时）

两种打开方式：

1. 纯本地（无需服务）：直接用浏览器打开 `/workspace/web/index.html`
   （经典脚本 `engine.js` + `app.js`，file:// 下全部功能可用，
   「与 Python 核对」按钮会提示改用 parity 测试锁定）。
2. 带 Python 权威 API：`bash gui.sh` 或
   `python3 -m negotreaty serve`（默认 http://127.0.0.1:8765）。

建议走查顺序（与 DOM 冒烟第 8 组同构）：

1. 启动后默认载入 **双人提前解约局 `two_player_after`**：
   操作面板可见 EC-2P-01 条款与 09:35 通知说明；点「一键跑完本局面脚本」，
   记录表 12 条、交割表 2 行（S1）、报告卡含 S2「解约生效结算」；
   点「独立复算」应全部通过。
2. 下拉选择 **「验收局 · 13:40/13:45 同意延长 → 13:55 反悔」**
   （分组「延长反悔验收局 · 政策实验室（P1/P2 同局）」）。
   左列「政策实验室」面板头部应显示 `证据合同 20/20 通过` 与
   schema `negotreaty-policy-comparison/v1`；下方代价表列出
   P1 17 条/14:10 与 P2 20 条/13:55。
3. 在「局面操作 ⓪」或实验室 P1/P2 分段点 **P2**：桌面立即用同一规格
   重跑 9 动作脚本；记录表出现 2 条 `escrow_deposit`、2 条
   `escrow_refund`（「托管原路退回」），库存面板出现运行开立的
   `ESCROW_TE2`，返还表恰 2 行 RCL-001/RCL-002（来源
   `staged_escrow_refund`），S3 报告卡显示
   「跳过：P2 已通知即时解约退款 / P2 已于 12-04 13:55 即时退场」。
4. 在实验室「离席后分别重开 A/B 的交易记录」点 **乙方 B 的可见流水**：
   判定徽章为 `判定 P2 · staged_escrow_refund`，实际退还筹码显示
   `{'chip': 1}`，被锁定的对方私有回执为 `XCR-002-PRV-A（可见于 A）`，
   凭据卡中 PRV-A 为 `cred-locked` 占位；切到 **甲方 A** 则看到
   `{'silk': 1}` 与锁定 `XCR-003-PRV-B`。
5. 记录表筛选栏点 **「政策/凭据」**：只剩 extension_consent /
   stage_deferred / escrow_deposit / escrow_refund / exit_credential
   行，无 delivery；点「全部」恢复。
6. 环探索器依次点 **同时净额 / 托管释放** 与 **缺货开关**：
   net 正常显示「同时净额交割完成（净腿过账）」；escrow 正常显示
   `ESCROW_RUN_01` 终态 `{'grain': 0, 'silk': 0, 'cloth': 0}`；
   打开缺货开关后 escrow 行显示 RC2「需 2 / 有 1 / 缺 1」、
   `transferred_qty=0，transferred_legs=0（zero_half_ok=true）`
   与「缺货拒绝：已缴存全部原路退回」。下方六行矩阵、判定规则与
   20 项检查可逐条核对。
7. 点实验室头部 **「与 Python /api/policy-lab 核对」**：
   http 服务在线时做 JS↔Python 深比较并显示一致；file:// 下显示
   已由 `tests/policy_lab_parity.cjs` 锁定的说明（`crosscheck-ok`）。
8. 顶部「与 Python 权威结果比对」在 serve 模式下应提示
   「JS ↔ Python 八局面同构比对一致」。

CLI 等价走查：

```bash
python3 -m negotreaty scenario two_player_extension_renedge --policy confirm_net_adjacent
python3 -m negotreaty scenario two_player_extension_renedge --policy staged_escrow_refund
python3 -m negotreaty verify output/savegame_two_player.json
```

---

## 7. 验证边界与已知限制（务必随报告阅读）

- **本执行环境没有浏览器二进制**（`chromium`/`chromium-browser`/
  `google-chrome`/`firefox` 均不存在，也无 Playwright/Puppeteer 浏览器），
  因此未做真实浏览器像素级/事件级验证。前端验证由两层替代完成：
  1. `tests/web_dom_smoke.cjs` 在 Node `vm` 中以最小 DOM 垫片加载
     真实的 `web/engine.js` 与 `web/app.js`（与浏览器相同的经典脚本
     加载路径），真实触发 init、事件委托、渲染与状态切换，84 项断言；
  2. 实启 Python HTTP 服务对全部 API 与静态资源做 curl 实测。
  引擎语义本身由 Python 50 项单测、JS/Python 8 局面 parity 与
  政策实验室整对象深比较三重锁定。
- 若在有浏览器的环境复核，建议按第 6 节走查一遍并打开 DevTools
  Console 确认无报错（冒烟垫片不覆盖真实布局/CSS 与真实
  `fetch`/`localStorage` 行为；localStorage 路径在垫片中已模拟并断言
  自动存档写入）。
- 项目保持零第三方依赖：Python 仅标准库；前端为经典脚本 + 手写
  SHA-256/JSON 规范化，无需 `npm install` 或构建步骤。

---

## 8. 关键文件地图

- Python 权威引擎与政策：
  `negotreaty/engine.py`（Session/结算/环清算/阶段托管/凭据/分方判定）、
  `negotreaty/policy.py`（三画像与 `resolve_policy`）、
  `negotreaty/policy_lab.py`（证据合同）、
  `negotreaty/scenarios.py`（全部内置局面 builder 与条款常量）、
  `negotreaty/ring.py`（最小环/净额）、`negotreaty/verify.py`
  （审计与复算）、`negotreaty/cli.py`（demo/policy-lab/scenario/serve）、
  `negotreaty/webserver.py`（静态托管 + `/api/*`）。
- 浏览器端：`web/engine.js`（引擎同语义移植 + `buildPolicyLab` 镜像）、
  `web/app.js`（桌面渲染、操作入口、政策实验室面板与事件委托）、
  `web/index.html`、`web/styles.css`。
- 测试：`tests/test_engine.py`（15）、`tests/test_policy.py`（35，
  含 CLI 子进程与 ThreadingHTTPServer API 测试）、
  `tests/js_parity.cjs`、`tests/policy_lab_parity.cjs`、
  `tests/web_dom_smoke.cjs`（8 组 84 断言）。
- 证据产物：`output/policy_comparison.json`（20 项实测检查）、
  `output/checklist.json`（22 条需求核对）、
  `output/parity_expected.json`（JS/Python 八局面基准）、
  `output/engine_results.json`、`output/verification_all.json`、
  `output/verification_report.json`、`output/savegame_two_player.json`。
- 一键回归：`run.sh`（五阶段）。
