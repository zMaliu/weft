# REA 借鉴评估

> 状态：草案 · 待确认
> 读者：项目 owner（只读第 1、6、9 节）／AI（读第 3–5 节的落点与约束）
> 最后核对时间：2026-12-11
> 对象：[morluto/rea](https://github.com/morluto/rea)（REA = Reverse Engineer Anything；MIT；TypeScript；2026-12-11 查询约 49.6 万 star；本地浅克隆约 203MB）

---

## 1. 结论

**不能"引用代码"，能"引用设计"。**

- REA 是 203MB 的 TypeScript 工程 + 原生逆向工具链（Ghidra / IDA / Hopper）+ MCP 服务器；Weft 是零依赖、无构建、JSON 文件存储的 Node web 服务。领域不同（逆向二进制 vs 立项与推进），底座不同（MCP 宿主 vs 服务端单次 fetch）。MIT 允许复制，但复制任何一个模块都会让本项目第一次引入依赖与构建，直接违反 [09-开发规范 §5.1](09-开发规范.md)。
- 真正值钱的是 REA 把 **"AI 的结论必须有证据、必须说清不知道什么"** 做成了数据结构 + 校验 + 交付协议。Weft 的差距恰好在这里：AI 输出有结构校验（`generateValidated`），但没有出处、没有未知项、没有"草稿 → 写入"的统一闸门。
- 建议：不引入 REA 依赖，按第 4 节做 3 个最小改造，合计约 3 人天。

## 2. 为什么值得看：两个项目同构

| REA 的做法 | Weft 的对应位置 | 现状 |
|---|---|---|
| 每条结论挂 Evidence（含 confidence / limitations / 出处） | 想法验证结论、PR 审核 finding | 计数级："证据来自 N 轮回答"（`public/ideas.js`）；审核只有 file/line |
| unknown 是正式实体，有状态、有证据、有解决条件 | 想法验证的 `nextSteps` | 只有动作，没有状态、没有回填闭环 |
| skill 只放路由与纪律，细节按需加载 | `docs/09` §4.1 提示词入仓 | prompt 里硬编码长文与 JSON 示例 |
| 契约单一源 → 生成文档 / 错误表 / 目录，CI `--check` | prompt schema、validator、UI 三处双写 | `docs/09` §9 P1-5 已列为待办（`docs/09-开发规范.md`，第 252 行） |
| setup：计划 → 批准 → 幂等应用（带备份） | 场景/任务有 draft，框架/架构直接落库 | 只有两个专用 draft，无通用 apply、无备份 |
| doctor 每个失败项自带"下一步做什么" | 同步失败原因、设置页 | 无统一自检端点；不探 GitHub 权限与 webhook |

## 3. 可借鉴清单（按价值排序）

| # | 模式 | REA 证据 | 对 Weft 的价值 | 迁移成本 | 风险 |
|---|---|---|---|---|---|
| 1 | 证据等级 `observed / derived / inferred`，是字段不是文案 | `src/domain/evidence.ts:257`；`docs/reference/mcp-contracts.md` | 高 | 小 | 字段空转（AI 全填 inferred） |
| 2 | unknown 一等实体：问题、影响、所需权限、解决证据 | `src/domain/residualUnknown.ts:93-130`；`record_unknown` / `update_unknown` 工具 | 高 | 小 | 被误读成"不用查了" |
| 3 | 部分事实 ≠ 缺失（"分页耗尽不等于源完整"） | `docs/development/tool-design.md:260`；`references/evidence-workflows.md:34-40` | 高 | 小 | 需在 UI 明确"未覆盖" |
| 4 | 交付预算 ≠ 准入限制：超出预算只摘要 + 给引用和游标，从不拒绝任务 | `docs/development/tool-design.md:293-316`；默认 32 KiB | 高 | 小 | 摘要丢关键事实 |
| 5 | plan → approve → apply：先给计划，无批准不写；幂等 + 备份 | `src/application/Setup.ts:96,437`；`AGENTS.md:17` | 高 | 中 | 审批疲劳（每步都确认） |
| 6 | doctor：每个失败项一句人话 + 一条可执行下一步 | `src/application/Doctor.ts:265-277`；`src/application/SetupNextStep.ts` | 中高 | 小 | 探针本身失败要能区分 |
| 7 | 契约单一源 + 生成物 `--check` + 文档事实门禁 | `src/contracts/advertisedTool.ts`；`scripts/generate-error-schema.mjs`；`scripts/check-doc-facts.mjs` | 中高 | 中 | 生成器变复杂 |
| 8 | 错误代数带 retry 类（same_call / change_first / never） | `src/domain/analysisErrorClassification.ts:154` | 中 | 小 | 手写 tag 表易腐化 |
| 9 | skill = 路由 + 纪律，细节进 references（渐进披露） | `.agents/skills/reverse-engineer-anything/SKILL.md`（540 行 + 9 篇） | 中 | 小 | 本项目 prompt 是固定调用，没有 tool 循环，抄长文只会烧 token |
| 10 | 测试：断言结构化事实；malformed 必须有合法 control 对照 | `docs/development/testing.md:783-789,871-878` | 中 | 小 | 与现有 node:test 习惯一致，成本低 |

## 4. 三个最小改造（可直接开工）

### A. AI 输出带「证据 / 未知项 / 置信」

**改哪**：`src/ai/v2-prompts.mjs` 三个 system（想法验证 `IDEA_SYSTEM`、仓库分析 `REPOSITORY_SYSTEM`、PR 审核 `REVIEW_SYSTEM`）；`src/ai/v2.mjs` 三个 normalize/validate；`src/ai/run.mjs` 的 `generateValidated`；`public/ideas.js`、`public/progress.js`；`src/v2/store.mjs` 读时归一（老数据补默认值，不做迁移）。

**字段（以想法验证为例）**：

```json
{
  "analysis": {
    "verdict": "caution",
    "evidence": [{ "kind": "qa", "round": 2, "quote": "用户原话里的 8~12 个字符片段", "supports": "支撑哪条结论" }],
    "unknowns": [{ "id": "UQ-1", "question": "待验证的问题", "impact": "不验证会怎样", "verify": "下一步验证动作", "status": "open" }],
    "confidence": "derived"
  }
}
```

**关键取舍**：

- `confidence` **不由 AI 自评**：由系统按证据算——有 `kind:"qa"` 证据 = `derived`，只有想法原文 = `inferred`；人确认后写入时才升为 `observed`。这是 REA「证据等级只能被更高权限升级」的最小版，也符合 P3「AI 不能签自己的字」。
- `quote` 必须能在输入（想法原文 + 问答）里按子串找到，找不到就让校验失败、带错误回灌重试（R-08 的既有机制）。REA 的"可核验"在这里只花一行 `indexOf`。
- 实现细节：`generateValidated({ validate })` 目前只收到 `parsed`，要改成 `validate(parsed, ctx)` 把想法/问答原文传进去；否则"引文可核验"做不到。
- 渲染：证据折叠显示，未验证项单独一栏（默认收起），与 `progress.js:107-114` 的 `<details class="advice-fold">` 保持同一组件。

**验收**：`npm test` 全绿；新增 3 条反例测试（R-05）：无证据的 verdict 被拒、引文对不上原文时触发一次重试、未知项为空数组被拒。

**量**：6 个文件，8~10 个测试。

### B. 契约单一源

**现状**：`v2-prompts.mjs` 每个任务的 JSON 示例手写在字符串里；`v2.mjs` 的 normalize/validate 手写；范围常量也分散（`validate.mjs:11` 的 `FIB_ESTIMATES` 与 `v2.mjs:31` 的 `V2_ESTIMATES`）。`docs/09` §9 P1-5 已点名"prompt schema / validator 条件 / gates 判据三处收敛"。

**改法**：新增 `src/ai/schema.mjs`（纯数据、零依赖）：每个任务的字段、类型、范围、ID 前缀、示例值。`v2-prompts.mjs` 用 `renderExample(schema)` 拼 JSON 示例；`v2.mjs` 的 validate 从同一份读枚举与范围；再加一条一致性测试：prompt 文本里出现的字段名必须 ⊆ schema（防回退）。

**顺序**：先加"双源一致性测试"锁定现状，再切源。先红后绿，避免一次性重写校验器（`v2.mjs` 1345 行、`validate.mjs` 724 行，重写风险高）。

**量**：4~5 个文件，6~8 个测试。

### C. 通用 plan → apply

**现状**：`src/v2/store.mjs:136-150` 只有 `scenarioDraft` / `taskPlanDraft` 两个专用草稿；框架、架构、审核结果直接落库；apply 时整表覆盖任务。

**改法**：抽通用草稿 `aiDraft { draftId, stage, at, before, after }`；路由 `POST /api/v2/ai/draft/:id/apply`、`.../discard`；apply 前写 `data/v2/backup/<projectId>/<ts>.json`（留最近 5 份）；apply 带 `Idempotency-Key`，重复 apply 返回首次结果（R-11）；只允许改草稿覆盖到的字段，不做整表覆盖。

**量**：6~7 个文件，8~10 个测试。

**可选 D（半天）**：`GET /api/v2/doctor`——DeepSeek key 可用性（目前只在 `/healthz` 与 legacy `/api/ai/status` 暴露）、GitHub token 是否有 repo/hook 权限（现在只验 `/user`）、webhook 是否注册、上次同步失败原因。设置页一个"自检"按钮，每条失败给一句人话 + 下一步。

## 5. 不借鉴 / 要小心

- **不引入 MCP、TypeScript、zod、构建步骤。** REA 的模式是"约束的形式"，不是那套工程。
- **不另造证据库。** REA 需要 `retained evidence` 会话账本，是因为它一次分析会产生 MB 级结果；Weft 的"完整原文"就是 `data/v2` 里的 JSON 本身，摘要 + 展开一个 details 组件够了。
- **不抄 500 行 skill。** Weft 的 AI 是服务端固定调用，没有 tool-use 循环、没有多轮自主探索；把 REA 的 SKILL.md 搬进 system prompt 只会增加 token。可借鉴的是"阶段纪律写进 prompt 资产、细节留在 docs"。
- **许可与合规**：MIT 允许复制（保留版权声明），但 REA 的免责声明限定"合法研究、互操作、你拥有的软件"；逆向竞品的结论不能直接当产品证据或不加说明地对外背书。
- **别在规范上加生成器。** 本项目 `docs/09` 自身还是"草案·待确认"，且仓库根目录没有 `.git`（§9 P0-1 未完成）；先有版本历史，再谈文档生成门禁。

## 6. 如果目标不是"借鉴"而是"用 REA"

| 路线 | 做法 | 结论 |
|---|---|---|
| 人工上游 | 团队本地 `npx rea-agents setup`，用 agent 分析竞品/第三方 app，结论贴回想法验证区作为 qa 证据 | **可行、零开发**；需要本地逆向引擎；只对"看得到但没源码"的东西有价值 |
| 服务端接入 | Weft 进程内接 MCP、管理子进程与引擎 | **不做**：违反零依赖（§5.1）、需要本地 GUI 引擎、许可与安全边界不清 |
| DSH 插件 | 若"这个项目"指 DeepSeek Harness 宿主而非 Weft：REA 官方 topics 含 `dsh-plugin`，社区有 `Fanqi89/dsh-rea` 桥接 | 与 Weft 无关；装宿主侧即可 |

## 7. 落地顺序

| 顺序 | 做什么 | 人天 | 判据 |
|---|---|---|---|
| 1 | 契约一致性测试（锁定现状，不加功能） | 0.5 | 双源不一致时测试变红 |
| 2 | 改造 A（证据 / 未知项 / 置信）先上想法验证区 | 1 | 无证据 verdict 被拒；引文可核验；3 条反例 |
| 3 | 改造 C（通用 plan→apply + 备份 + 幂等） | 1 | 重复 apply 不重复写；可回滚 |
| 4 | 改造 B（契约单一源） | 1 | 单测全绿且 prompt 字段 ⊆ schema |
| 5 | 可选 D（doctor） | 0.5 | 每条失败给下一步；设置页可见 |

## 8. 参考

- REA 仓库：<https://github.com/morluto/rea>（MIT），官网 <https://rea.tools>
- 关键文件（本地浅克隆 `/tmp/rea-repo`，临时）：
  - `.agents/skills/reverse-engineer-anything/SKILL.md` + `references/`（9 篇）
  - `src/domain/evidence.ts`、`src/domain/residualUnknown.ts`
  - `src/application/Setup.ts`、`src/application/Doctor.ts`
  - `docs/development/tool-design.md`、`docs/reference/mcp-contracts.md`
  - `scripts/check-doc-facts.mjs`、`scripts/generate-error-schema.mjs`
- 本项目现状依据：`src/ai/*.mjs`、`src/v2/store.mjs`、`server/index.mjs`、`public/ideas.js`、`public/progress.js`；`docs/09` P1-5。

## 9. 待确认

1. "借鉴引用"指哪种：**借鉴设计**（本文默认）／真的把 REA 当工具用／其实问的是 DSH 宿主项目？
2. 是否要我直接做改造 A（先在想法验证区上线，不动框架/架构链路）？
3. 项目根目录没有 `.git`；本次只新增本文档。要不要先 `git init` 再改代码（§9 P0-1）？
