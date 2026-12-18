# 工作台与 API（v5）

## 一、两个工作区

```
想法评估区：一句想法 → AI 可行性判断 → 可选转入项目
项目流程：① 想法讨论 → ② 功能设计 → ③ 接口设计 → ④ 开发交付（可关联 GitHub）
```

- **想法验证区**：结论（go / caution / no-go）+ 目标用户 + 建议范围 + 先不做 + 风险 + 理由 + 下一步 + 成功信号。
- **主工作区**：一屏一个步骤；从想法转入的项目直接从「框架」开始（画像已预填）。
- **GitHub**：设置页填 token（本机 0600 保存）；确认架构后自动建私有仓库；进度页可建仓/关联/同步提交与 PR。

## 二、API

服务：`node server/index.mjs`，默认 `127.0.0.1:3410`，零依赖。

### 想法验证

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v2/ideas` | 想法列表（含结论） |
| POST | `/api/v2/ideas` | `{idea,name?}` 创建 |
| GET | `/api/v2/idea?id=` | 想法 + 分析 |
| POST | `/api/v2/ideas/analyze` | `{idea}` → 202 job；AI 可行性分析 |
| POST | `/api/v2/ideas/transfer` | 转入主工作区，返回新项目（同样自动建仓） |
| POST | `/api/v2/idea/archive` | `{id,archived?}` 归档 / 恢复想法（归档后不出现在工作台） |

### 项目（主工作区）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v2/home` | 项目列表；`?archived=1` 时包含已归档 |
| POST | `/api/v2/projects` | 直接创建项目；已连接 GitHub 时自动建仓并返回 github/githubError |
| POST | `/api/v2/project/archive` | `{id,archived?}` 归档 / 恢复项目；归档后暂停 GitHub 同步 |
| GET | `/api/v2/project?id=` | project / clarify / framework / architecture / github / progress / stats |
| POST | `/api/v2/clarify/ask` | `{project,answers?}` → 202 job |
| POST | `/api/v2/clarify/summary` | → 202 job |
| POST | `/api/v2/clarify/save-summary` | 保存需求画像 |
| POST | `/api/v2/clarify/confirm` | → 进入框架 |
| POST | `/api/v2/framework/generate` / `refine` | → 202 job |
| POST | `/api/v2/framework/save` / `confirm` | 保存 / 进入架构 |
| POST | `/api/v2/architecture/generate` / `refine` | → 202 job |
| POST | `/api/v2/architecture/save` / `confirm` | 保存 / 进入进度（确认时尝试自动建仓） |
| POST | `/api/v2/progress/save` | 保存任务状态 |
| POST | `/api/v2/progress/advice` | → 202 job（有 GitHub 时结合提交/PR） |

### GitHub / 设置

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v2/settings` | `{github:{connected,login}}`（不含 token） |
| POST | `/api/v2/settings/github` | `{token}` 校验并保存 |
| DELETE | `/api/v2/settings/github` | 断开 |
| POST | `/api/v2/project/github/create` | `{project,name?,private?}` 建仓 |
| POST | `/api/v2/project/github/link` | `{project,repo:'owner/name'}` 关联已有仓库 |
| POST | `/api/v2/project/github/sync` | 手动同步仓库信息、最近提交、打开 PR |
| GET | `/api/v2/project/github?id=` | 单个项目的 GitHub 信息 + 全局同步状态（前端 30s 轮询） |
| GET | `/api/v2/github/status` | 授权状态 + 自动同步状态（lastRun / lastResult） |
| POST | `/api/v2/github/sync-all` | → 202 job；立即同步所有已关联仓库 |
| GET | `/api/v2/auth/status` | 查看 OAuth 登录状态与工作台管理员权限 |
| GET | `/api/v2/auth/github/start`、`/api/v2/auth/github/callback` | 发起 GitHub 登录并完成回调 |
| POST | `/api/v2/auth/logout` | 退出 Weft |
| POST | `/api/v2/project/team` | 负责人保存成员分工、模块编辑和任务编辑权限 |
| POST | `/api/v2/project/team/sync` | 从 GitHub 刷新协作者 |
| POST | `/api/v2/project/team/acknowledge` | 记录当前成员已查看首次团队提示 |
| POST | `/api/v2/project/module` | 负责人或获授权成员修改指定模块内容 |
| POST | `/api/v2/project/tasks` | 只更新已授权的任务与提交的字段 |
| POST | `/api/v2/project/assign-tasks` | AI 按模块/角色/负载分配现有任务 |
| POST | `/api/v2/project/plan-tasks` | AI 按模块+团队重新规划任务（含建议分支） |
| POST | `/api/v2/project/review/human` | 负责人人工复核（通过/退回） |
| POST | `/api/v2/project/review/merge` | 负责人复核后合并所审核版本的 PR |
| POST | `/api/v2/project/scaffold` | `{project,force?}` → 202 job；按 tech 生成骨架并提交 main |
| GET | `/api/v2/project/review/diff` | `?id=项目ID&pr=编号&page=页码`，供负责人查看 PR 文件差异 |
| POST | `/api/v2/project/review` | `{project,pr?,branch?,base?}` → 202 job，保存审核报告和审核版本 |
| POST | `/api/v2/project/github/issues` | 给任务创建 GitHub Issues，写回 task.issue |
| POST | `/api/github/webhook` | GitHub 事件回调（不登录，HMAC 校验；网关放行） |
| GET | `/api/v2/github/repos` | 当前账号可见的仓库 + 是否已导入 |
| POST | `/api/v2/github/import` | `{repo:'owner/name'}` 导入单个仓库为项目 |
| POST | `/api/v2/github/import-all` | `{includePrivate?,includeForks?}` → 202 job；导入全部 |

导入的仓库会创建 `step='progress'` 的项目：`origin.kind='github'`、`github` 已关联、`tech` 来自语言统计、`folders` 来自仓库顶层目录；重复导入会跳过。

AI 动作统一 202 + `GET /api/ai/jobs/<id>` 轮询（1.3s，最长 360s）。

## 三、数据

```
data/v2/ideas/<id>.json     想法 + 分析 + projectId
data/v2/projects/<id>.json  项目（clarify / framework / architecture / github / progress）
data/v2/settings.json       GitHub token（0600）
```

项目步骤：`clarify → framework → architecture → progress`；从想法转入时 step 直接为 `framework`，画像已确认。

## 四、AI

| 场景 | 函数 | 产出 |
|---|---|---|
| 想法验证 | `validateIdea` | verdict / summary / 用户 / 范围 / 风险 / 下一步 / 成功信号 |
| 追问 | `askClarify` | 3–5 个问题，最多 8 轮；可以追加自由文本继续讨论 |
| 画像 | `summarize` | users / goal / 范围 / 不做 / 约束 / 成功标准 |
| 框架 | `generateFramework` / `refineFramework` | 模块 / 技术 / 接口 / 任务 |
| 架构 | `generateArchitecture` / `refineArchitecture` | 分层 / 目录 / 决策 |
| 进度 | `adviseProgress` | 下一步建议；可选 GitHub 活动 |

输出都做结构校验，失败带错误重试一次；key 只在 `apps/loom/.env`。

## 五、GitHub 自动同步

- 服务端启动 3 秒后做一次 boot sync，之后每 5 分钟同步所有已关联仓库（并发 3）。
- 打开项目时若 `github.syncedAt` 超过 60 秒，后台自动刷新（stale-while-revalidate）。
- **双向**：每次同步会拉取你本人名下未导入的仓库（自动导入），并移除已不属于你的仓库项目；主工作区新建项目会自动建仓并推送 README。
- 同步结果写入项目 `github.syncedAt / lastAttemptAt / syncError`；失败只影响该项目，卡片显示警告。
- **仓库删除**：同步遇到 404 时，纯导入项目（origin=github 且没有任务/决策）会自动删除；有本地工作的项目保留，写入 `repoMissing / missingSince` 并显示警告。
- 间隔由 `LOOM_GITHUB_SYNC_MS` 控制（默认 60000）；测试可用 `LOOM_GITHUB_SYNC_DISABLE=1` 关闭。
- **分支**：每次同步拉取分支列表，并为新增/变更的分支补最新提交；项目 `github.branches` 保存分支名、sha、最新提交（最多 20，按提交时间倒序）。
- 首页/设置页可看全局状态；进度页每 30 秒刷新卡片，设置页可「立即同步」。

### Webhook（实时）

- 每个仓库在同步时自动注册 `POST <LOOM_PUBLIC_URL>/api/github/webhook`（默认 `https://loom.mlserver.us.ci/api/github/webhook`），事件：push / pull_request / issues。
- 网关对 `/api/github/webhook` 不做 session 校验；Weft 用 `X-Hub-Signature-256` + 本机 secret 做 HMAC-SHA256 校验，失败 401。
- 收到事件后立即同步对应仓库并更新任务；失败不影响响应（202）。
- secret 自动生成并保存在 settings.json；仓库的 `webhookId` / `webhookError` 会写回项目。

### 任务自动更新

- 任务字段 `issue` 对应 GitHub issue 编号。
- 同步时：issue closed → 任务 `done`；issue 开着且最近 commit 消息包含 `#编号` → 任务 `doing`。
- 对于没有任何任务的仓库（例如没有 open issues），可在进度页点「同步任务到 GitHub Issues」生成任务。

## 六、界面原则

一屏一个主任务；主按钮 ≤ 3；标题一句、说明一行；渐进式披露；AI 建议默认收起；纸感 + 衬线 + mono 微标签。
