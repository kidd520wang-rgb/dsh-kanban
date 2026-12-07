# dsh-kanban

一个给 **[DeepSeek Harness](https://github.com/deepseek-ai)** 用的类 Jira 任务看板 · A Jira-like kanban board for DeepSeek Harness.

**中文** · [English](#english)

> **大多数看板：你去改卡片状态。**
> **这个看板：会话在动，卡片自己走。**
> 顺带记录 AI 与你的工时。

![看板随会话自动流转](docs/demo.gif)

<sub>上面是真实运行的录屏：发一条消息 → 卡片自动进入「进行中」→ 输出完成 → 自动进入「待验收」→ 追问 → 回到「进行中」→ 按 Esc 中止 → 进入「暂停」并标注原因。</sub>

![看板界面](docs/screenshot-board.png)

---

## 中文

### 它是什么

每张卡片背后不是一个待办条目，而是**一个真实可打开的会话**。

任务关联会话，会话反过来告诉你自己属于哪个任务。你在会话里干活，卡片自己往右走——不用手动维护状态。

### 效果

#### 一、会话活动自动驱动卡片状态

AI 一开始输出，卡片自动进入「进行中」；输出完成，自动进入「待验收」；中止、报错、崩溃，则进入「暂停」并标注原因。

```text
                     回合开始
        待办 ────────────────────▶ 进行中
                                      │
                     回合结束         │
          ┌───────────────┬───────────┴────────────┐
     正常完成        中止 / 出错                  进程崩溃
          │       输出被截断                        │
          ▼               ▼                         ▼
       待验收           暂停                      暂停
```

| 回合结束原因 | 落到哪一列 | 卡片标签 | 含义 |
|---|---|---|---|
| 正常完成 | 待验收 | — | 有成果待确认 |
| 用户中止 | 暂停 | 已中止 | 你自己停下的 |
| 模型报错 | 暂停 | 出错 | 调用失败 |
| 输出被截断 | 暂停 | 未完成 | 触到 token 上限 |
| 进程崩溃 | 暂停 | 已中断 | 回合没结束进程就没了 |
| 又是你跟进 | **回到进行中** | — | 发一条消息即可唤醒 |

**「已完成」只有你能拖进去。** 自动规则永不触碰「已完成」和「归档」——那是人的判断。

#### 二、任务与会话双向关联

卡片上列出它关联的会话，点一下直接跳进那个对话。会话头部则显示「看板任务 · KB-xx」，点一下回到看板。

**一个会话只能属于一个任务**，Host 侧强制校验。已在别处的会话，在选择器里灰显并标注「已关联」，选不了。

#### 三、工时量化

卡片底部给出四个数：

| 指标 | 含义 | 性质 |
|---|---|---|
| **AI** | 会话回合的运行时长 | **实测**（起止时间戳） |
| **人工** | 回合结束到你下次输入的等待 | 推断（有封顶） |
| **输入** | 你的真实输入次数 | **实测**（唯一被观测到的人类动作） |
| ⏸ | 离开超过阈值才回来的次数 | 实测 |

看板顶部有汇总：`8 任务 · 6h 26m AI · 3h 47m 人工 · 38 输入 · 10m 每次输入 · 992.4k tokens`。

其中**「每次输入」最值得看**——分子分母都是客观事实，不依赖推断。

> **请把它当相对指标，不要当绝对工时。**
> 它测的是人机交互密度，不是人力投入。AI 跑的时候你可能在吃饭，认真思考 20 分钟也可能被算出 10 分钟。适合比较「哪个任务更吃我的时间」，不适合填工时报表。

两个封顶都可配置，默认：单回合 AI 最长计 30 分钟，单段等待最长计 10 分钟。

#### 四、其余能力

- **建任务时顺带建会话**：自动在选定工作区创建会话，写入开场消息（任务标题+说明），并命名为任务标题。开场消息不是装饰——DSH 对空白会话渲染引导页，只有写入了才有真正的对话界面
- **分类**：一次性 / 常驻，顶部可按分类筛选，带实时计数
- **批量归档会话**：归档或删除卡片时，逐个勾选要一并归档的会话。**默认一个都不勾**，普通删除不影响任何会话
- **单文件存储**：一份全局看板，跨工作区共享，原子写入 + 串行锁

### 安装

要求 DSH `0.2.2-rc.5` 或更新版本，无额外依赖。

**第一步：装进你的 profile**

```bash
cd ~/.dsh/profiles/<你的 profile>
npm install kidd520wang-rgb/dsh-kanban
```

> npm 注册表上另有一个同名的 `dsh-kanban` 包，**与本项目无关**。上面这条命令直接从 GitHub 安装，不会装错。

**第二步：启用**

打开 DSH 的插件管理，找到 `dsh-kanban` 打开开关。

或手动写入 profile 的 `cordis.patch.yml`：

```yaml
- id: dsh-kanban
  name: 'dsh-kanban'
  config: {}
```

**第三步：刷新页面**

侧边栏底部出现「看板」图标，点开即用。

#### 从本地目录安装（用于开发）

```bash
cd ~/.dsh/profiles/<你的 profile>/node_modules

# Windows
mklink /J dsh-kanban D:\path\to\dsh-kanban

# macOS / Linux
ln -s /path/to/dsh-kanban dsh-kanban
```

改代码后重载插件即可生效，不需要重新安装。

#### 调整工时阈值

```yaml
- id: dsh-kanban
  name: 'dsh-kanban'
  config:
    aiTurnCapMinutes: 30      # 单回合 AI 工时上限
    humanGapCapMinutes: 10    # 单段人工等待上限
```

### 使用

**新建任务**：点「+ 新建任务」，勾选「同时新建会话」（默认开启），选择工作区，创建。

**关联已有会话**：卡片上的「+」，列表按最近活动排序，支持搜索。

**归档 / 删除**：

| 操作 | 卡片 | 会话 |
|---|---|---|
| 归档 | 移到归档区，数据保留 | 只归档你勾选的 |
| 恢复 | 回到看板（默认落「已完成」） | 恢复该任务名下所有已归档会话 |
| 删除 | 彻底移除 | 只归档你勾选的，默认一个都不动 |

### Agent 工具

插件注册了 6 个工具，和界面走同一套 Host 方法，行为一致。

| 工具 | 作用 |
|---|---|
| `kanban_list` | 列出全部任务 |
| `kanban_create` | 新建任务，可带 `sessionIds`、`kind` |
| `kanban_update` | 改标题/说明/状态/优先级/分类/标签/关联会话 |
| `kanban_archive` | 归档；`restore: true` 恢复；`archiveSessionIds` 指定一并归档的会话 |
| `kanban_delete` | 删除；`archiveSessionIds` 指定一并归档的会话 |
| `kanban_link_session` | 关联或取消关联一个会话 |

### 数据

单一全局文件，跨工作区共享：

```
$DSH_HOME/data/dsh-kanban/board.json
```

写入是原子的（临时文件 + 重命名），并经单一锁串行化——会话事件和界面操作可能同时改它。文件损坏时会另存为 `board.json.corrupt-<时间戳>` 再重建空板，不会静默丢弃。

看板不往会话日志里写任何东西，关联只记录 id。因此看板不随会话的导出、fork 或回放一起走。

### 已知限制

- 会话选择器只列当前会话目录里的会话，不跨工作区
- 跳转依赖 `uiWorkspace.openSession()`；该服务不可用时点击会提示具体原因，不会静默失败
- 崩溃检测依赖 DSH 的 `interrupted` 标记，它在会话下次加载时补写。崩溃后再也没打开过的会话，卡片会停在最后已知的列
- 无多人协作与权限控制，面向单机自用

---

## English

> **Most boards: you move the card.**
> **This one: the session moves, and the card follows.**
> It also counts the AI's hours and yours.

### What it is

Behind every card is not a ticket — it is **a real session you can open**.

A task links sessions, and a session names the task it belongs to. Do the work in the session and the card moves itself; nobody has to keep the status up to date.

### What it looks like

#### 1. Session activity drives card status

Start talking to an agent and the card moves to *In progress*. When it finishes, it moves to *In review*. Abort, error, or crash and it lands in *Paused* with the reason on the card.

```text
                      turn starts
        To do ──────────────────────▶ In progress
                                          │
                      turn ends           │
          ┌───────────────┬───────────────┴────────────┐
      completed      aborted / error           process died
          │          output truncated                 │
          ▼               ▼                           ▼
      In review        Paused                      Paused
```

| How the turn ended | Column | Badge | Meaning |
|---|---|---|---|
| Completed | In review | — | There is a result to check |
| You aborted it | Paused | Aborted | You stopped it yourself |
| Model failed | Paused | Failed | The call errored |
| Output truncated | Paused | Truncated | Hit the token ceiling |
| Process died | Paused | Interrupted | The turn never closed |
| You follow up | **Back to In progress** | — | One message wakes it up |

**Only you can move a card to *Done*.** The automatic rules never touch *Done* or *Archived* — those are human decisions.

#### 2. Tasks and sessions are linked both ways

A card lists its sessions; one click opens that conversation. The session header shows `Kanban · KB-xx`, and clicking it returns to the board.

**A session may belong to exactly one task**, enforced on the Host. Sessions owned by another live card appear greyed out as *already linked* and cannot be selected.

#### 3. Effort accounting

Each card reports four numbers:

| Metric | Meaning | Nature |
|---|---|---|
| **AI** | Turn execution time | **Measured** (start/end timestamps) |
| **Human** | The wait from turn end to your next prompt | Inferred, capped |
| **Prompts** | Your real input count | **Measured** (the only observed human action) |
| ⏸ | Times you were away past the threshold | Measured |

The board header sums them: `8 tasks · 6h 26m AI · 3h 47m human · 38 prompts · 10m per prompt · 992.4k tokens`.

**"Per prompt" is the number worth trusting** — both sides are observed facts, not inference.

> **Treat this as a relative indicator, not an absolute timesheet.**
> It measures interaction density, not human labour. The agent may work while you are at lunch, and twenty minutes of real thinking can be credited as ten. It is good for comparing which task consumes you most; it is not good for a timesheet.

Both caps are configurable. Defaults: a single turn counts at most 30 minutes, a single wait at most 10.

#### 4. Everything else

- **Create the session with the task** — it is created in the chosen workspace, seeded with the task title and description, and renamed to the task. The seed matters: DSH renders a blank session as its Hero page, so only a seeded session has a real conversation view
- **Task kinds** — one-off or standing, with a filter row and live counts
- **Batch session archiving** — archiving or deleting a card lets you tick which of its sessions to retire. **None are ticked by default**, so a plain delete leaves every session running
- **One global board file** — shared across workspaces, written atomically under a single lock

### Install

Requires DSH `0.2.2-rc.5` or newer. No extra dependencies.

**1. Install into your profile**

```bash
cd ~/.dsh/profiles/<your-profile>
npm install kidd520wang-rgb/dsh-kanban
```

> There is an unrelated `dsh-kanban` on the npm registry. The command above installs straight from GitHub, so it cannot pick up the wrong package.

**2. Enable it**

Open the DSH plugin manager and switch `dsh-kanban` on.

Or add the row to your profile's `cordis.patch.yml`:

```yaml
- id: dsh-kanban
  name: 'dsh-kanban'
  config: {}
```

**3. Refresh the page**

A board icon appears at the bottom of the sidebar.

#### From a local checkout (development)

```bash
cd ~/.dsh/profiles/<your-profile>/node_modules

# Windows
mklink /J dsh-kanban D:\path\to\dsh-kanban

# macOS / Linux
ln -s /path/to/dsh-kanban dsh-kanban
```

Reload the plugin after editing; no reinstall needed.

#### Tuning the effort caps

```yaml
- id: dsh-kanban
  name: 'dsh-kanban'
  config:
    aiTurnCapMinutes: 30      # per-turn AI cap
    humanGapCapMinutes: 10    # per-wait human cap
```

### Usage

**Create a task** — press `+ New task`, keep *Create session* ticked (default), pick a workspace.

**Link an existing session** — press `+` on a card; the list is newest-first with search.

**Archive / delete**:

| Action | Card | Sessions |
|---|---|---|
| Archive | Moves to the archive area, data kept | Only the ones you tick |
| Restore | Back to the board (defaults to *Done*) | Restores every archived session under that task |
| Delete | Removed permanently | Only the ones you tick; none by default |

### Agent tools

Six tools, sharing the same Host methods as the UI.

| Tool | Purpose |
|---|---|
| `kanban_list` | List all tasks |
| `kanban_create` | Create a task, optionally with `sessionIds` and `kind` |
| `kanban_update` | Update title, description, status, priority, kind, tags, sessions |
| `kanban_archive` | Archive; `restore: true` restores; `archiveSessionIds` picks sessions |
| `kanban_delete` | Delete; `archiveSessionIds` picks sessions |
| `kanban_link_session` | Link or unlink one session |

### Data

One global file, shared across workspaces:

```
$DSH_HOME/data/dsh-kanban/board.json
```

Writes are atomic (temp file plus rename) and serialized through one lock, because session events and UI actions can mutate the board at the same time. A corrupt file is preserved as `board.json.corrupt-<timestamp>` rather than discarded.

Nothing is written into session logs: linking records an id only, so the board does not travel with a session's export, fork, or replay.

### Known limitations

- The session picker lists sessions from the session directory, not across every workspace
- Navigation depends on `uiWorkspace.openSession()`; when unavailable the click reports the reason instead of failing silently
- Crash detection relies on DSH's `interrupted` marker, written when the session is next loaded. A session that crashed and is never reopened leaves its card in the last known column
- No multi-user support or permissions; built for a single local installation

---

## License

[MIT](LICENSE)
