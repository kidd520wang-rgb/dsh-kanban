/**
 * Client half of the kanban board.
 *
 * Registers one main panel (keyed `main` entry, the mechanism the plugin manager
 * page uses), its sidebar launcher row, and a chip per session header naming the
 * task that session belongs to.
 *
 * No Harness Client package is imported as a module: React comes from the
 * loader's `require`, all state is component-local, and Host data arrives over
 * the bundle's own `/plugins/dsh-kanban/rpc` route. Session creation, navigation
 * and archiving go through the host services the Client context already owns
 * (`ctx.sessions`, `ctx.uiWorkspace`, `ctx.workspaces`).
 *
 * NOTE: this file is UTF-8 without BOM on purpose. Do not round-trip it through
 * tools that assume the system ANSI code page.
 */

window.__ModuleLoader__.load({
  // Must match the bundle's package name exactly. A mismatch registers the
  // factory under one id while the loader requests another, and re-executing
  // then trips "duplicate factory registration".
  id: 'dsh-kanban',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'dsh-kanban'
    const RPC_URL = '/plugins/dsh-kanban/rpc'
    const NS = 'dshKanban'

    /**
     * Design tokens, mirroring a Stripe-style console
     * (near-white canvas): near-white canvas, opaque white
     * cards on hairline borders, navy text, one Blurple accent.
     */
    const T = {
      bg: '#f6f9fc',
      panel: '#ffffff',
      panelSoft: '#fcfdfe',
      text: '#0a2540',
      muted: '#425466',
      faint: '#697386',
      accent: '#635bff',
      accentHover: '#7a73ff',
      ok: '#09825d',
      okBg: '#d7f7ee',
      warn: '#b54708',
      warnBg: '#fef3d7',
      bad: '#cb2431',
      badBg: '#ffe8e8',
      line: '#e6ebf1',
      lineSoft: '#f0f4f8',
      rowHover: '#fafcfe',
      pillBg: '#f0f4f8',
      pillText: '#697386',
      headText: '#8792a2',
      shadow: 'rgba(50, 50, 93, .12)',
      shadowSoft: 'rgba(50, 50, 93, .06)',
      shadowLift: 'rgba(50, 50, 93, .16)',
      focusRing: 'rgba(99, 91, 255, .14)',
      scrim: 'rgba(10, 37, 64, .38)',
    }

    /** Live columns, in board order. `archived` renders separately. */
    const COLUMNS = [
      { status: 'todo', key: 'colTodo', hint: 'hintTodo', accent: '#8792a2' },
      { status: 'in_progress', key: 'colDoing', hint: 'hintDoing', accent: T.accent },
      { status: 'review', key: 'colReview', hint: 'hintReview', accent: '#b54708' },
      // `paused` sits next to review: a turn that stopped for any reason other
      // than normal completion produced nothing to review, but still wants eyes.
      { status: 'paused', key: 'colPaused', hint: 'hintPaused', accent: '#cb2431' },
      { status: 'done', key: 'colDone', hint: 'hintDone', accent: T.ok },
    ]

    /** Human wording and colours for the pause causes reported by the Host. */
    const PAUSE_LABELS = {
      aborted: { key: 'pauseAborted', tone: 'muted' },
      error: { key: 'pauseError', tone: 'bad' },
      'max-tokens': { key: 'pauseMaxTokens', tone: 'warn' },
      interrupted: { key: 'pauseInterrupted', tone: 'warn' },
      synthesized: { key: 'pauseSynthesized', tone: 'muted' },
    }

    const PRIORITIES = ['low', 'medium', 'high', 'critical']

    /**
     * Task kinds. `recurring` is a standing/routine job (never "finished");
     * `oneoff` is a single delivery. The filter row switches between them.
     */
    const KINDS = ['oneoff', 'recurring']

    const KIND_KEYS = { oneoff: 'kindOneoff', recurring: 'kindRecurring' }

    /** Filter values: 'all' plus each kind. */
    const KIND_FILTERS = ['all', 'oneoff', 'recurring']

    /**
     * Display density. A 1080p laptop panel is narrow enough that the standard
     * card wastes most of its height on padding, yet the board has to stay
     * readable; the tier trades chrome for rows.
     */
    const DENSITIES = ['compact', 'standard', 'comfortable']

    const DENSITY_KEYS = {
      compact: 'densityCompact',
      standard: 'densityStandard',
      comfortable: 'densityComfortable',
    }

    /**
     * Per-tier geometry. `compact` also drops the description, tags and the
     * per-session rows, keeping identity, title, priority, kind and a session
     * count — what a scan actually reads.
     */
    /** Left/right half of a CSS padding shorthand, e.g. '13px 12px 12px' → '12px'. */
    function horizontalPadding(shorthand) {
      const parts = String(shorthand).trim().split(/\s+/)
      if (parts.length === 4) return parts[1] + ' ' + parts[3]
      if (parts.length === 3) return parts[1]
      if (parts.length === 2) return parts[1]
      return parts[0]
    }

    const DENSITY_METRICS = {
      compact: {
        cardPadding: '7px 9px', cardGap: 5, listGap: 5,
        titleSize: 12.5, descSize: 11, metaSize: 10,
        columnPadding: '9px 8px 8px', columnGap: 6,
        showDesc: false, showTags: false, showSessionList: false,
      },
      standard: {
        cardPadding: '12px 13px', cardGap: 8, listGap: 9,
        titleSize: 13.5, descSize: 12, metaSize: 10.5,
        columnPadding: '13px 12px 12px', columnGap: 9,
        showDesc: true, showTags: true, showSessionList: true,
      },
      comfortable: {
        cardPadding: '16px 17px', cardGap: 10, listGap: 12,
        titleSize: 14.5, descSize: 12.5, metaSize: 11,
        columnPadding: '16px 15px 15px', columnGap: 11,
        showDesc: true, showTags: true, showSessionList: true,
      },
    }

    /** Remember the chosen density across sessions; storage can be unavailable. */
    const DENSITY_STORAGE_KEY = 'dsh-kanban.density'

    function readStoredDensity() {
      try {
        const raw = window.localStorage.getItem(DENSITY_STORAGE_KEY)
        return DENSITIES.includes(raw) ? raw : null
      } catch { return null }
    }

    function storeDensity(value) {
      try { window.localStorage.setItem(DENSITY_STORAGE_KEY, value) } catch { /* private mode */ }
    }

    /**
     * Every entry in `COLUMNS` needs a minimum column width plus a gap, so a panel
     * narrower than this cannot show them side by side without clipping.
     *
     * Derived from the two constants below rather than hard-coded: the board used
     * to hard-code 842 (four columns), which silently went stale when `paused`
     * made it five, leaving the last column wrapped onto a clipped second row.
     */
    const COLUMN_MIN_WIDTH = 240
    const BOARD_GAP = 14
    const BOARD_MIN_WIDTH = COLUMNS.length * COLUMN_MIN_WIDTH + (COLUMNS.length - 1) * BOARD_GAP

    const PRIORITY_KEYS = {
      low: 'priorityLow',
      medium: 'priorityMedium',
      high: 'priorityHigh',
      critical: 'priorityCritical',
    }

    /** Priority accent; muted for low, loud for critical. */
    const PRIORITY_COLORS = {
      low: '#8792a2',
      medium: '#635bff',
      high: '#b54708',
      critical: '#cb2431',
    }

    const COPY = {
      zh: {
        panel: '看板',
        title: '看板',
        subtitle: '每张卡片可关联一个或多个会话',
        refresh: '刷新',
        loading: '加载中…',
        newTask: '新建任务',
        create: '创建',
        save: '保存',
        cancel: '取消',
        edit: '编辑',
        remove: '删除',
        close: '收起',
        searchSession: '搜索会话标题或 ID',
        noMatch: '没有匹配的会话',
        running: '运行中',
        linkSession: '关联会话',
        unlink: '取消关联',
        sessions: '会话',
        noSession: '未关联会话',
        noMoreSessions: '没有其他会话',
        emptyColumn: '暂无任务',
        emptyArchive: '没有归档任务',
        untitled: '未命名会话',
        cannotOpen: '无法定位该会话',
        titlePlaceholder: '任务标题',
        descPlaceholder: '说明（可选）',
        kindLabel: '分类',
        kindOneoff: '一次性',
        kindRecurring: '常驻',
        density: '密度',
        densityCompact: '紧凑',
        densityStandard: '标准',
        densityComfortable: '舒适',
        densityAuto: '已自动降档',
        densityAutoHint: '面板宽度不足以并排显示所有列，已自动使用更紧凑的密度。',
        filterAll: '全部',
        deleteWithSessions: '同时归档这些会话',
        selectedCount: '已选 {n}',
        takenByOthers: '已被其他任务占用',
        andMore: '还有 {n} 个',
        showingOf: '仅显示 {shown} / {total}，请用搜索缩小范围',
        alreadyLinked: '已关联',
        colTodo: '待办',
        colDoing: '进行中',
        colReview: '待验收',
        colPaused: '暂停',
        hintPaused: '输出中断，需要处理',
        pauseAborted: '已中止',
        effortAi: 'AI',
        effortHuman: '人工',
        effortHint: 'AI 为会话回合运行时长；人工为回合结束后到下次输入之间的等待时长，单段封顶 10 分钟',
        effortPrompts: '输入',
        effortPromptsHint: '你的真实输入次数。系统注入的上下文不计入。',
        effortBreaksHint: '有几次离开超过阈值才回来，反映任务被打断的程度',
        statPrompts: '输入次数',
        statPerPrompt: '每次输入',
        statTasks: '任务',
        statAi: 'AI 工时',
        statHuman: '人工工时',
        statRatio: '人机比',
        pauseError: '出错',
        pauseMaxTokens: '未完成',
        pauseInterrupted: '已中断',
        pauseSynthesized: '待确认',
        pauseReasonHint: '会话输出没有正常完成',
        colDone: '已完成',
        colArchived: '归档',
        hintTodo: '尚未开始',
        hintDoing: '正在处理',
        hintReview: '等待确认',
        hintDone: '已交付',
        archive: '归档',
        restore: '恢复',
        archiveTask: '归档任务',
        archiveWithSessions: '同时归档关联会话',
        archiveHint: '归档只移出看板，不会删除数据。关联会话默认保留，勾选的会一并归档。',
        deleteHint: '删除只移除卡片。关联会话默认保留，勾选的会一并归档。',
        confirmDelete: '删除这一个任务卡片？未勾选的会话会保留。',
        creatingSession: '正在新建会话…',
        newSessionCreated: '已为新任务新建会话',
        createWithSession: '同时新建会话',
        createWithSessionHint: '新建一个空白会话并自动关联到这张卡片',
        workspace: '工作区',
        change: '更换',
        done: '完成',
        noWorkspace: '没有可用的工作区，请先在左侧新建',
        crashed: '看板渲染失败',
        retry: '重试',
        sessionArchiveFailed: '会话归档失败',
        sessionArchived: '已归档 {n} 个会话',
        timeNow: '刚刚',
        timeMinutes: '{n} 分钟前',
        timeHours: '{n} 小时前',
        timeDays: '{n} 天前',
        timeMonths: '{n} 个月前',
        sessionRestored: '已恢复 {n} 个会话',
        sessionUnarchiveFailed: '会话恢复失败',
        sessionRenameFailed: '会话重命名失败',
        sessionSeedFailed: '写入首条消息失败',
        archiveDone: '已归档',
        priority: '优先级',
        priorityLow: '低',
        priorityMedium: '中',
        priorityHigh: '高',
        priorityCritical: '紧急',
        chip: '看板任务',
        total: '共',
        tasks: '个任务',
      },
      en: {
        panel: 'Kanban',
        title: 'Kanban board',
        subtitle: 'Each card can link one or more sessions',
        refresh: 'Refresh',
        loading: 'Loading…',
        newTask: 'New task',
        create: 'Create',
        save: 'Save',
        cancel: 'Cancel',
        edit: 'Edit',
        remove: 'Delete',
        close: 'Close',
        searchSession: 'Search session title or id',
        noMatch: 'No matching session',
        running: 'Running',
        linkSession: 'Link session',
        unlink: 'Unlink',
        sessions: 'Sessions',
        noSession: 'No session linked',
        noMoreSessions: 'No other sessions',
        emptyColumn: 'No tasks',
        emptyArchive: 'Nothing archived',
        untitled: 'Untitled session',
        cannotOpen: 'Cannot locate that session',
        titlePlaceholder: 'Task title',
        descPlaceholder: 'Details (optional)',
        kindLabel: 'Kind',
        kindOneoff: 'One-off',
        kindRecurring: 'Recurring',
        density: 'Density',
        densityCompact: 'Compact',
        densityStandard: 'Standard',
        densityComfortable: 'Comfortable',
        densityAuto: 'Auto',
        densityAutoHint: 'The panel is too narrow for every column, so a denser tier is applied.',
        filterAll: 'All',
        deleteWithSessions: 'Also archive these sessions',
        selectedCount: '{n} selected',
        takenByOthers: 'Taken by another task',
        andMore: '{n} more',
        showingOf: 'Showing {shown} of {total} — narrow with search',
        alreadyLinked: 'linked',
        colTodo: 'To do',
        colDoing: 'In progress',
        colReview: 'Review',
        colPaused: 'Paused',
        hintPaused: 'Output stopped, needs attention',
        pauseAborted: 'Aborted',
        effortAi: 'AI',
        effortHuman: 'Human',
        effortHint: 'AI time is turn execution; human time is the wait after a turn until your next prompt, capped at 10 minutes per stretch',
        effortPrompts: 'Prompts',
        effortPromptsHint: 'Your real prompts. Injected context is not counted.',
        effortBreaksHint: 'How many times you were away longer than the threshold',
        statPrompts: 'Prompts',
        statPerPrompt: 'Per prompt',
        statTasks: 'Tasks',
        statAi: 'AI time',
        statHuman: 'Human time',
        statRatio: 'Human:AI',
        pauseError: 'Failed',
        pauseMaxTokens: 'Truncated',
        pauseInterrupted: 'Interrupted',
        pauseSynthesized: 'Unconfirmed',
        pauseReasonHint: 'The session did not finish its output normally',
        colDone: 'Done',
        colArchived: 'Archived',
        hintTodo: 'Not started',
        hintDoing: 'Being worked on',
        hintReview: 'Awaiting confirmation',
        hintDone: 'Delivered',
        archive: 'Archive',
        restore: 'Restore',
        archiveTask: 'Archive task',
        archiveWithSessions: 'Also archive linked sessions',
        archiveHint: 'Archiving only moves the card off the board; nothing is deleted. Linked sessions are kept unless you tick them.',
        deleteHint: 'Deleting removes only the card. Linked sessions are kept unless you tick them.',
        confirmDelete: 'Delete this card? Unticked sessions are kept.',
        creatingSession: 'Creating a session…',
        newSessionCreated: 'Created a session for the new task',
        createWithSession: 'Also create a session',
        createWithSessionHint: 'Create a blank session and link it to this card',
        crashed: 'Board failed to render',
        retry: 'Retry',
        workspace: 'Workspace',
        change: 'Change',
        done: 'Done',
        noWorkspace: 'No workspace available; create one in the sidebar first',
        sessionArchiveFailed: 'Session archive failed',
        sessionArchived: 'Archived {n} session(s)',
        timeNow: 'just now',
        timeMinutes: '{n} min ago',
        timeHours: '{n} h ago',
        timeDays: '{n} d ago',
        timeMonths: '{n} mo ago',
        sessionRestored: 'Restored {n} session(s)',
        sessionUnarchiveFailed: 'Session restore failed',
        sessionRenameFailed: 'Session rename failed',
        sessionSeedFailed: 'Session seed failed',
        archiveDone: 'Archived',
        priority: 'Priority',
        priorityLow: 'Low',
        priorityMedium: 'Medium',
        priorityHigh: 'High',
        priorityCritical: 'Critical',
        chip: 'Board task',
        total: 'Total',
        tasks: 'Tasks',
      },
    }

    /**
     * Last-resort translate when the slot supplied none.
     *
     * Returns the key itself. That is intentionally ugly: a raw `colTodo` on
     * screen points straight at a broken locale registration, whereas the old
     * Chinese-reading fallback produced plausible text and hid the fault for
     * months. Never add a language here.
     */
    function identityT(key) {
      return key
    }

    async function rpc(method, args) {
      const response = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, args }),
      })
      if (!response.ok) throw new Error('RPC ' + method + ': HTTP ' + response.status)
      const payload = await response.json()
      if (!payload.ok) throw new Error(payload.error || 'RPC ' + method + ' failed')
      return payload.data
    }

    /**
     * Session rows from the live client catalog.
     *
     * `SessionListState` is `{ ids, byId, phase }` — there is no `items` array,
     * and a `SessionSummary` keys its identity as `id`, not `sessionId`. Both
     * details are easy to get wrong and previously produced an always-empty
     * picker, so read them explicitly here.
     *
     * Subagent sessions are skipped: a card should point at a conversation the
     * user can actually open.
     */
    function snapshotSessions(ctx) {
      const sessions = ctx.get('sessions')
      if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return []
      try {
        const snap = sessions.list.getSnapshot()
        if (!snap || !Array.isArray(snap.ids) || !snap.byId) return []
        const rows = []
        for (const rawId of snap.ids) {
          const row = snap.byId[rawId]
          if (!row) continue
          if (row.origin === 'subagent') continue
          rows.push({
            sessionId: String(rawId),
            title: row.displayTitle || row.title || '',
            cwd: typeof row.cwd === 'string' ? row.cwd : undefined,
            running: Boolean(row.running),
            updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
            // `mainView` marks the session the centre column is actually showing.
            // It is the only reliable signal a root-scoped panel can use to learn
            // the user's current workspace.
            mainView: (row.retainedBy && row.retainedBy.mainView ? row.retainedBy.mainView : 0) > 0,
          })
        }
        return rows
      } catch { /* a not-yet-ready catalog is not an error */ }
      return []
    }

    /**
 * Whether two session snapshots carry the same values.
 *
 * Deliberately compares only the fields the board renders; adding a field here
 * must mean the UI reads it, otherwise a real change could be suppressed.
 *
 * @param a - previous rows.
 * @param b - freshly built rows.
 * @returns true when the arrays would render identically.
 */
function sameSessions(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.sessionId !== y.sessionId) return false
    if (x.title !== y.title) return false
    if (x.cwd !== y.cwd) return false
    if (x.running !== y.running) return false
    if (x.updatedAt !== y.updatedAt) return false
    if (x.mainView !== y.mainView) return false
  }
  return true
}

/**
 * Whether two workspace snapshots carry the same values.
 *
 * `sessionIds` is compared by content: a workspace gaining or losing a session must
 * count as a change, because `guessWorkspace` reads it.
 *
 * @param a - previous rows.
 * @param b - freshly built rows.
 * @returns true when the arrays would render identically.
 */
function sameWorkspaces(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.workspaceId !== y.workspaceId) return false
    if (x.path !== y.path) return false
    if (x.title !== y.title) return false
    const xs = x.sessionIds ?? []
    const ys = y.sessionIds ?? []
    if (xs.length !== ys.length) return false
    for (let k = 0; k < xs.length; k++) if (xs[k] !== ys[k]) return false
  }
  return true
}

/** A readable short identity for a session that has no title yet. */
    function shortSessionId(id) {
      return String(id).replace(/^session-/, '').slice(0, 8)
    }

    /** Session ids currently known to the Client catalog, or undefined. */
    function catalogHas(ctx, sessionId) {
      const sessions = ctx.get('sessions')
      if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return undefined
      try {
        const snap = sessions.list.getSnapshot()
        if (!snap || !snap.byId) return undefined
        return Boolean(snap.byId[sessionId])
      } catch {
        return undefined
      }
    }

    /**
     * Reveal a session in the main view and report the real outcome.
     *
     * `uiWorkspace.openSession` delegates to `replaceMain`, which calls
     * `sessions.retain(target, { source: 'mainView' })`. That throws when the
     * session is not in the Client catalog — the normal state right after this
     * plugin creates one. The previous implementation ignored the return value
     * and had no try/catch, so a failed navigation looked like nothing happened.
     *
     * The catalog is refreshed once before navigating, because `sessions.create`
     * publishes asynchronously and a card often carries a session id the list has
     * not observed yet.
     *
     * @param ctx - client context providing `uiWorkspace`.
     * @param sessionId - the session to reveal.
     * @returns null on success, or a readable reason.
     */
    async function openSession(ctx, sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (id === '') return 'empty session id'

      const uiWorkspace = ctx.get('uiWorkspace')
      if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') {
        return 'workspace navigation is unavailable'
      }

      // A session created moments ago may not be in the list yet; retain() would
      // then throw. One refresh closes that window.
      if (catalogHas(ctx, id) === false) {
        const sessions = ctx.get('sessions')
        if (sessions && typeof sessions.refresh === 'function') {
          try { await sessions.refresh() } catch { /* navigation still gets a try */ }
        }
      }

      try {
        uiWorkspace.openSession(id)
      } catch (error) {
        // `replaceMain` throws when `sessions.retain()` rejects the target. That
        // almost always means the catalog lacks the row, which is the actionable
        // fact; report it instead of the generic retain message.
        if (catalogHas(ctx, id) === false) return 'session is not in the client catalog'
        return error instanceof Error ? error.message : String(error)
      }

      // Verify against the live catalog: a silent no-op must not look like success.
      if (catalogHas(ctx, id) === false) {
        return 'session is not in the client catalog'
      }
      return null
    }

    /**
     * Rename a session so it is recognizable in the sidebar and on the card.
     *
     * A freshly created session has no title, so the Host falls back to the
     * directory name (`deepseek-harness`, `cicd`). A card that then shows
     * "cicd" looks like it linked the wrong thing, which is exactly the
     * confusion this avoids: the session is named after its task instead.
     *
     * @param ctx - client context owning `ctx.sessions`.
     * @param sessionId - the session to rename.
     * @param title - desired title; the Host normalizes acceptance.
     * @returns null on success, or a readable failure reason.
     */
    async function renameSession(ctx, sessionId, title) {
      const sessions = ctx.get('sessions')
      if (!sessions || typeof sessions.retain !== 'function') return 'sessions unavailable'
      if (typeof title !== 'string' || title.trim() === '') return null
      let reference
      try {
        reference = sessions.retain(sessionId, { source: 'dsh-kanban' })
        await reference.ready
        const result = await reference.binding.session.rename(title.trim())
        if (!result.ok) return result.error?.message ?? 'rename rejected'
        return null
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      } finally {
        try { reference?.release() } catch { /* already released */ }
      }
    }

    /**
     * Workspace rows: `{ workspaceId, path, title, sessionIds }`.
     *
     * A session created without a target lands in whatever directory the Host
     * defaults to, which is not the user's project. The board therefore asks the
     * user to pick a workspace and passes its `path` as the new session's `cwd`.
     */
    function snapshotWorkspaces(ctx) {
      const workspaces = ctx.get('workspaces')
      if (!workspaces || !workspaces.list || typeof workspaces.list.getSnapshot !== 'function') return []
      try {
        const snap = workspaces.list.getSnapshot()
        if (!snap || !Array.isArray(snap.items)) return []
        return snap.items
          .filter(row => row && typeof row.path === 'string' && row.path !== '')
          .map(row => ({
            workspaceId: String(row.workspaceId ?? row.path),
            path: row.path,
            title: typeof row.title === 'string' && row.title.trim() !== ''
              ? row.title.trim()
              // Fall back to the directory name so the picker never shows a raw path.
              : row.path.split(/[\\/]/).filter(Boolean).pop() || row.path,
            sessionIds: Array.isArray(row.sessionIds) ? row.sessionIds : [],
          }))
      } catch { /* not ready */ }
      return []
    }

    /**
     * Guess the workspace the user is in.
     *
     * Order of evidence:
     *   1. the session the centre column is showing (`retainedBy.mainView`) —
     *      this is the user's actual current workspace;
     *   2. the newest session that has a `cwd`;
     *   3. the first workspace row.
     *
     * The board is root-scoped, so without (1) any answer is a guess; the picker
     * still shows every workspace so a wrong guess is one click away.
     */
    function guessWorkspace(workspaces, sessions) {
      if (workspaces.length === 0) return undefined
      const matchFor = (cwd) => workspaces.find(space => samePath(space.path, cwd))

      const mainRow = sessions.find(row => row.mainView && row.cwd)
      if (mainRow) {
        const match = matchFor(mainRow.cwd)
        if (match) return match
      }
      for (const row of sessions) {
        if (!row.cwd) continue
        const match = matchFor(row.cwd)
        if (match) return match
      }
      return workspaces[0]
    }

    /** Compare two filesystem paths ignoring separators, case and trailing slash. */
    function samePath(a, b) {
      const norm = (value) => String(value)
        .replace(/[\\/]+/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase()
      return norm(a) === norm(b)
    }

    /**
     * Create a Host session.
     * @param ctx - client context owning `ctx.sessions`.
     * @param cwd - working directory for the new session; the workspace path.
     * @returns the new session id.
     */
    async function createSession(ctx, cwd) {
      const sessions = ctx.get('sessions')
      if (!sessions || typeof sessions.create !== 'function') {
        throw new Error('session creation is unavailable in this client')
      }
      return await sessions.create(cwd ? { cwd } : {})
    }

    /**
     * Seed a freshly created session with an opening message.
     *
     * A session with no events is `blank`, and the Conversation panel renders the
     * centred Hero — which shows the Workspace picker — for any blank session:
     *
     *   const hero = sessionId === undefined
     *     || (shellPhase === 'blank' && (openState === 'open' || summaryBlank === true))
     *
     * So a card linking an empty session appears to "jump to the workspace
     * picker" even though navigation succeeded. One durable prompt makes the
     * session non-blank and gives it a real first turn, so the link lands on the
     * conversation itself.
     *
     * @param ctx - client context owning `ctx.sessions`.
     * @param sessionId - session to seed.
     * @param text - opening message text.
     * @returns null on success, or a readable reason.
     */
    async function seedSession(ctx, sessionId, text) {
      const sessions = ctx.get('sessions')
      if (!sessions || typeof sessions.retain !== 'function') return 'sessions unavailable'
      const body = typeof text === 'string' ? text.trim() : ''
      if (body === '') return null

      let reference
      try {
        reference = sessions.retain(sessionId, { source: 'dsh-kanban' })
        await reference.ready
        const session = reference.binding.session
        if (!session || typeof session.prompt !== 'function') return 'session prompt is unavailable'
        const result = await session.prompt([{ type: 'text', text: body }], 'queue')
        if (!result.ok) return result.error?.message ?? 'prompt rejected'
        return null
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      } finally {
        try { reference?.release() } catch { /* already released */ }
      }
    }

    /**
     * Archive one session; returns an error string when refused.
     *
     * `stopActivity: true` is required, not optional. Without it the Host asks its
     * `workspace/session-activity` listeners and throws `WorkspaceActiveSessionError`
     * for any session still doing work — so archiving a live conversation silently
     * failed and the row reappeared. Retiring a task is an explicit operator
     * action, so stopping its work is the intent; the Host writes the archive set
     * before asking providers to stop, which is what keeps the wake-ups blocked.
     */
    /**
     * Session ids the Host currently holds archived.
     *
     * Read from the workspaces snapshot rather than tracked locally, so restoring
     * a task also restores sessions archived from other surfaces — the user's
     * expectation is that a task and its conversations move together.
     *
     * @param ctx - client context owning `ctx.workspaces`.
     * @returns the archived ids, or an empty array when unavailable.
     */
    function archivedSessionIds(ctx) {
      const workspaces = ctx.get('workspaces')
      if (!workspaces || !workspaces.list || typeof workspaces.list.getSnapshot !== 'function') return []
      try {
        const snap = workspaces.list.getSnapshot()
        return snap && Array.isArray(snap.archivedSessionIds) ? snap.archivedSessionIds : []
      } catch {
        return []
      }
    }

    /**
     * Unarchive one session; returns an error string when refused.
     *
     * Idempotent on the Host: an id that is not archived is a no-op, not an error.
     *
     * @param ctx - client context owning `ctx.workspaces`.
     * @param sessionId - session to restore.
     * @returns null on success, or a readable reason.
     */
    async function unarchiveSession(ctx, sessionId) {
      const workspaces = ctx.get('workspaces')
      if (!workspaces || typeof workspaces.unarchiveSession !== 'function') return 'unavailable'
      try {
        await workspaces.unarchiveSession(sessionId)
        return null
      } catch (error) {
        const name = error && error.name ? error.name + ': ' : ''
        const message = error instanceof Error ? error.message : String(error)
        return name + message
      }
    }

    async function archiveSession(ctx, sessionId) {
      const workspaces = ctx.get('workspaces')
      if (!workspaces || typeof workspaces.archiveSession !== 'function') return 'unavailable'
      try {
        await workspaces.archiveSession(sessionId, { stopActivity: true })
        return null
      } catch (error) {
        const name = error && error.name ? error.name + ': ' : ''
        const message = error instanceof Error ? error.message : String(error)
        return name + message
      }
    }

    function sessionTitle(summary, t) {
      const title = summary && typeof summary.title === 'string' ? summary.title.trim() : ''
      if (title) return title
      const id = summary && summary.sessionId ? summary.sessionId : ''
      return id ? shortSessionId(id) : t('untitled')
    }

    /**
     * Short relative time for the card footer.
     *
     * Takes `t` so the units follow the active locale. Hardcoding them here kept
     * Chinese text on English boards — the most visible part of the mixed UI.
     *
     * @param iso - timestamp to describe.
     * @param t - translate bound to this plugin's namespace.
     * @returns a short label, or '' when the timestamp is unusable.
     */
    function relativeTime(iso, t) {
      if (!iso) return ''
      const then = Date.parse(iso)
      if (!Number.isFinite(then)) return ''
      const diff = Date.now() - then
      const min = Math.round(diff / 60000)
      if (min < 1) return t('timeNow')
      if (min < 60) return t('timeMinutes').replace('{n}', String(min))
      const hours = Math.round(min / 60)
      if (hours < 24) return t('timeHours').replace('{n}', String(hours))
      const days = Math.round(hours / 24)
      if (days < 30) return t('timeDays').replace('{n}', String(days))
      return t('timeMonths').replace('{n}', String(Math.round(days / 30)))
    }

    /**
     * Normalize one task row from the Host.
     *
     * The renderers read `task.sessionIds.map`, `task.tags.map` and so on, and a
     * throwing component blanks the entire slot entry. Older board files (or a
     * partial write) can omit these arrays, so every list is defaulted exactly
     * once here rather than guarded at each of the dozen read sites.
     */
    function normalizeTask(raw) {
      const task = raw && typeof raw === 'object' ? raw : {}
      return {
        id: String(task.id ?? ''),
        title: typeof task.title === 'string' ? task.title : '',
        description: typeof task.description === 'string' ? task.description : '',
        status: typeof task.status === 'string' ? task.status : 'todo',
        priority: typeof task.priority === 'string' ? task.priority : 'medium',
        kind: task.kind === 'recurring' ? 'recurring' : 'oneoff',
        tags: Array.isArray(task.tags) ? task.tags.filter(tag => typeof tag === 'string') : [],
        sessionIds: Array.isArray(task.sessionIds)
          ? task.sessionIds.filter(id => typeof id === 'string' && id !== '')
          : [],
        order: Number.isFinite(task.order) ? task.order : 0,
        createdAt: typeof task.createdAt === 'string' ? task.createdAt : '',
        updatedAt: typeof task.updatedAt === 'string' ? task.updatedAt : '',
        archivedAt: typeof task.archivedAt === 'string' ? task.archivedAt : null,
        // Host-computed effort, plus the labels it already formatted, so the card
        // never re-derives a number the Host owns.
        effort: normalizeEffort(task.effort),
        effortLabel: {
          ai: typeof task.effortLabel?.ai === 'string' ? task.effortLabel.ai : '0m',
          human: typeof task.effortLabel?.human === 'string' ? task.effortLabel.human : '0m',
        },
        pauseReason: typeof task.pauseReason === 'string' ? task.pauseReason : null,
        pausedSessionIds: Array.isArray(task.pausedSessionIds)
          ? task.pausedSessionIds.filter(id => typeof id === 'string')
          : [],
      }
    }

    /** Keep effort fields numeric so renderers never do arithmetic on undefined. */
    function normalizeEffort(raw) {
      const source = raw && typeof raw === 'object' ? raw : {}
      const out = {}
      for (const key of ['aiMs', 'humanMs', 'turns', 'userMessages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'breaks']) {
        out[key] = Number.isFinite(source[key]) && source[key] >= 0 ? source[key] : 0
      }
      return out
    }

    /**
     * Error boundary for the board panel.
     *
     * A throwing component replaces its slot entry with nothing, which is what
     * produced a completely blank panel. This keeps the failure visible and
     * recoverable instead of silent.
     */
    class BoardBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        // The host console keeps the stack for diagnosis.
        // eslint-disable-next-line no-console
        console.error('[dsh-kanban] board panel crashed:', error)
      }

      render() {
        if (this.state.error) {
          const message = this.state.error instanceof Error
            ? this.state.error.message
            : String(this.state.error)
          return h('div', { style: S.page },
            h('div', { style: S.crash },
              h('div', { style: S.crashTitle }, this.props.t ? this.props.t('crashed') : 'crashed'),
              h('code', { style: S.crashMessage }, message),
              h('button', {
                style: S.primaryBtn,
                onClick: () => this.setState({ error: null }),
              }, this.props.t ? this.props.t('retry') : 'retry')))
        }
        return this.props.children
      }
    }

    /** BoardPage wrapped so a render fault never blanks the whole slot. */
    function SafeBoardPage(props) {
      return h(BoardBoundary, props, h(BoardPage, props))
    }

    // ---------------------------------------------------------------- board page

    function BoardPage(props) {
      // The slot synthesizes `t` from the `locale: NS` registration. There is
      // deliberately no Chinese fallback here: it used to mask a failed
      // dictionary registration and made the board look translated when it was
      // showing raw key names. A missing `t` should be loud, not plausible.
      const t = props.t ?? identityT
      const [tasks, setTasks] = React.useState([])
      const [sessions, setSessions] = React.useState(() => props.getSessions())
      const [workspaces, setWorkspaces] = React.useState(() => props.getWorkspaces())
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [creating, setCreating] = React.useState(false)
      const [editingId, setEditingId] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [showArchive, setShowArchive] = React.useState(true)
      const [kindFilter, setKindFilter] = React.useState('all')
      // `null` until the first measure, so the auto tier does not flash compact.
      const [density, setDensity] = React.useState(() => readStoredDensity() ?? 'standard')
      const [panelWidth, setPanelWidth] = React.useState(null)
      // Sessions claimed by any live task, so the link picker can hide them.
      const [claimed, setClaimed] = React.useState([])
      // Host-computed totals for the effort strip, refreshed with the board.
      const [totals, setTotals] = React.useState(null)
      // Picker request: `{ taskId, available, takenByOthers }` or null. Held here
      // so the overlay renders at the board root rather than inside a card.
      const [picker, setPicker] = React.useState(null)
      const dragId = React.useRef(null)
      const pageRef = React.useRef(null)

      /**
       * Track the panel's own width. A media query cannot see it: the board lives
       * in a resizable main panel, not the viewport.
       */
      React.useEffect(() => {
        const node = pageRef.current
        if (!node || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver((entries) => {
          const width = entries[0]?.contentRect?.width
          if (typeof width === 'number') setPanelWidth(width)
        })
        observer.observe(node)
        return () => observer.disconnect()
      }, [])

      /**
       * Effective tier: an explicit choice wins, but a panel too narrow for four
       * columns steps down one level instead of relying on horizontal scrolling
       * alone. Clamped at `compact`.
       */
      const effectiveDensity = React.useMemo(() => {
        const narrow = typeof panelWidth === 'number' && panelWidth < BOARD_MIN_WIDTH
        if (!narrow) return density
        if (density === 'comfortable') return 'standard'
        return 'compact'
      }, [density, panelWidth])

      const metrics = DENSITY_METRICS[effectiveDensity] ?? DENSITY_METRICS.standard
      const autoDowngraded = effectiveDensity !== density

      const load = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
          const data = await props.call('board.load', {})
          setTasks((data.tasks ?? []).map(normalizeTask))
          setClaimed(Array.isArray(data.claimedSessionIds) ? data.claimedSessionIds : [])
          setTotals(data.totals ?? null)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setLoading(false)
        }
      }, [props])

      React.useEffect(() => { void load() }, [load])

      React.useEffect(() => {
        const tick = () => {
          // Keep the previous reference when the content is unchanged: React
          // re-renders on identity, and a no-op poll used to repaint the board
          // every five seconds regardless.
          const nextSessions = props.getSessions()
          setSessions(prev => (sameSessions(prev, nextSessions) ? prev : nextSessions))
          const nextWorkspaces = props.getWorkspaces()
          setWorkspaces(prev => (sameWorkspaces(prev, nextWorkspaces) ? prev : nextWorkspaces))
        }
        const timer = setInterval(tick, 5000)
        return () => clearInterval(timer)
      }, [props])

      const flash = (message) => {
        setNotice(message)
        setTimeout(() => setNotice(null), 5000)
      }

      const act = React.useCallback(async (run, optimistic) => {
        if (optimistic) optimistic()
        try {
          await run()
          await load()
        } catch (failure) {
          setError(failure.message)
          await load()
        }
      }, [load])

      // Kind filter applies to both live and archived cards, so the count and the
      // archive list stay consistent with what the filter claims to show.
      const matchesKind = (task) => kindFilter === 'all' || task.kind === kindFilter
      const liveAll = tasks.filter(task => task.status !== 'archived')
      const live = liveAll.filter(matchesKind)
      const archived = tasks.filter(task => task.status === 'archived' && matchesKind(task))
      const counts = {
        all: liveAll.length,
        oneoff: liveAll.filter(task => task.kind === 'oneoff').length,
        recurring: liveAll.filter(task => task.kind === 'recurring').length,
      }

      const archiveTask = async (task, sessionIdsToArchive) => {
        try {
          const selected = Array.isArray(sessionIdsToArchive) ? sessionIdsToArchive : []
          const result = await props.call('task.archive', {
            id: task.id,
            archiveSessionIds: selected,
          })
          const archiveSessionIds = result.archiveSessionIds ?? []
          const failures = await archiveSessions(archiveSessionIds)
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }

      /**
       * Archive each named session and summarise the outcome.
       *
       * A refusal used to be reported as a five-second toast carrying only the
       * first message, so a session that stayed in the sidebar looked like the
       * feature was broken rather than like a rejected request. The count and the
       * first reason now stay in the error line until the next action.
       */
      const archiveSessions = async (sessionIds) => {
        const failures = []
        for (const sessionId of sessionIds) {
          const reason = await props.archiveSession(sessionId)
          if (reason) failures.push({ sessionId, reason })
        }
        if (failures.length > 0) {
          const first = failures[0]
          const more = failures.length > 1 ? ' (+' + (failures.length - 1) + ')' : ''
          setError(t('sessionArchiveFailed') + ': ' + first.reason + more)
        } else if (sessionIds.length > 0) {
          flash(t('sessionArchived').replace('{n}', String(sessionIds.length)))
        }
        return failures
      }

      /**
       * Unarchive each named session and summarise the outcome.
       *
       * Symmetric with archiveSessions: restoring a card used to leave its
       * conversations archived, so the pair drifted apart and the card pointed at
       * rows the sidebar still hid.
       */
      const unarchiveSessions = async (sessionIds) => {
        const failures = []
        for (const sessionId of sessionIds) {
          const reason = await props.unarchiveSession(sessionId)
          if (reason) failures.push({ sessionId, reason })
        }
        if (failures.length > 0) {
          setError(t('sessionUnarchiveFailed') + ': ' + failures[0].reason +
            (failures.length > 1 ? ' (+' + (failures.length - 1) + ')' : ''))
        } else if (sessionIds.length > 0) {
          flash(t('sessionRestored').replace('{n}', String(sessionIds.length)))
        }
        return failures
      }

      /**
       * Link one session to one task, then reload.
       *
       * Lives on BoardPage because the picker is mounted here. `onLink` inside the
       * Column props is a different function: reaching for it as `props.onLink`
       * from this scope found BoardPage's own injected props, which have no such
       * key, so the click threw and was swallowed as "nothing happened".
       */
      const linkSession = async (taskId, sessionId) => {
        try {
          await props.call('task.linkSession', { id: taskId, sessionId })
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }

      /**
       * Restore an archived card together with the sessions that were archived
       * alongside it.
       *
       * Archiving removes the card and takes the ticked sessions out of the
       * sidebar; restoring must put both back. The ids come from the live archive
       * set, so this also repairs cards archived before the ids were tracked.
       */
      const restoreTask = async (task) => {
        try {
          await props.call('task.unarchive', { id: task.id })
          const archived = new Set(props.getArchivedSessionIds())
          const toRestore = task.sessionIds.filter(id => archived.has(id))
          await unarchiveSessions(toRestore)
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }

      /** Delete a card, archiving only the sessions the user ticked. */
      const deleteTask = async (task, sessionIdsToArchive) => {
        try {
          const selected = Array.isArray(sessionIdsToArchive) ? sessionIdsToArchive : []
          const result = await props.call('task.delete', {
            id: task.id,
            archiveSessionIds: selected,
          })
          const archiveSessionIds = result.archiveSessionIds ?? []
          const failures = await archiveSessions(archiveSessionIds)
          await load()
        } catch (failure) {
          setError(failure.message)
        }
      }

      return h('div', { style: S.page, ref: pageRef },
        h('style', { key: 'kb-canvas-css' }, CANVAS_CSS),
        h('header', { style: S.header },
          h('div', { style: S.titleGroup },
            h('h1', { style: S.title },
              t('title'),
              h('span', { style: S.countPill }, live.length)),
            h('p', { style: S.subtitle }, t('subtitle'))),
          h('div', { style: S.headerActions },
            error ? h('span', { style: S.error, title: error }, String(error).slice(0, 48)) : null,
            notice ? h('span', { style: S.notice }, notice) : null,
            h(DensitySwitch, {
              t,
              value: density,
              effective: effectiveDensity,
              autoDowngraded,
              onChange: (next) => {
                setDensity(next)
                storeDensity(next)
              },
            }),
            h('button', {
              style: S.ghostBtn,
              onClick: () => { void load() },
              title: t('refresh'),
            }, loading ? t('loading') : t('refresh')),
            h('button', {
              style: S.primaryBtn,
              onClick: () => setCreating(value => !value),
            }, creating ? t('cancel') : '+ ' + t('newTask')))),

        // Effort summary for the cards currently shown. Two durations side by
        // side, never a sum: the agent working and the person working are not
        // interchangeable units, and adding them would invent a number.
        totals && (totals.aiMs > 0 || totals.humanMs > 0)
          ? h('div', { style: S.stats },
            h('div', { style: S.statItem },
              h('span', { style: S.statValue }, String(live.length)),
              h('span', { style: S.statLabel }, t('statTasks'))),
            h('span', { style: S.statDivider }),
            h('div', { style: S.statItem },
              h('span', { style: S.statValue }, totals.label?.ai ?? '0m'),
              h('span', { style: S.statLabel }, t('statAi'))),
            h('div', { style: S.statItem },
              h('span', { style: S.statValue }, totals.label?.human ?? '0m'),
              h('span', { style: S.statLabel }, t('statHuman'))),
            totals.userMessages > 0
              ? h('div', { style: S.statItem },
                h('span', { style: S.statValue }, String(totals.userMessages)),
                h('span', { style: S.statLabel }, t('statPrompts')))
              : null,
            // The ratio that survives scrutiny: observed agent work divided by
            // observed human prompts.
            totals.userMessages > 0 && totals.aiMs > 0
              ? h('div', { style: S.statItem },
                h('span', { style: S.statValue }, formatDuration(totals.aiMs / totals.userMessages)),
                h('span', { style: S.statLabel }, t('statPerPrompt')))
              : null,
            totals.inputTokens + totals.outputTokens > 0
              ? h('div', { style: S.statItem },
                h('span', { style: S.statValue }, formatTokens(totals.inputTokens + totals.outputTokens)),
                h('span', { style: S.statLabel }, 'tokens'))
              : null)
          : null,

        // Kind filter: all / one-off / standing. Counts sit beside each label so
        // the current split is readable without opening anything.
        h('div', { style: S.filterBar },
          KIND_FILTERS.map(value => h('button', {
            key: value,
            style: kindFilter === value ? S.filterActive : S.filterIdle,
            className: kindFilter === value ? undefined : 'kb-btn',
            onClick: () => setKindFilter(value),
          },
          value === 'all' ? t('filterAll') : t(KIND_KEYS[value]),
          h('span', {
            style: kindFilter === value ? S.filterCountActive : S.filterCount,
          }, String(counts[value]))))),

        creating
          ? h(CreateForm, {
            t,
            // CreateForm guesses the default workspace from the newest session's
            // cwd, so both collections must reach it; omitting `sessions` crashed
            // the panel on open.
            sessions,
            workspaces,
            onCreate: async (input, withSession, workspace) => {
              try {
                let sessionId = null
                if (withSession) {
                  // Create the session in the chosen workspace so the card shows a
                  // meaningful project name instead of an unrelated directory the
                  // Host happened to default to.
                  sessionId = await props.createSession(workspace ? workspace.path : undefined)
                  input.sessionIds = [sessionId]
                }
                const created = await props.call('task.create', input)

                if (sessionId) {
                  // Order matters: seed first, then name. A blank session renders
                  // the Hero (workspace picker) instead of a conversation, so the
                  // opening prompt is what makes a card link land somewhere real.
                  const seedText = input.description
                    ? input.title + '\n\n' + input.description
                    : input.title
                  const seedFailure = await props.seedSession(sessionId, seedText)
                  if (seedFailure) setError(t('sessionSeedFailed') + ': ' + seedFailure)

                  // Name it after the task so the card is self-evident; without a
                  // title the Host falls back to the directory name.
                  if (created && created.id) {
                    const renameFailure = await props.renameSession(sessionId, input.title)
                    if (renameFailure && !seedFailure) setError(t('sessionRenameFailed') + ': ' + renameFailure)
                  }
                }

                setCreating(false)
                await load()
                if (sessionId) {
                  // The catalog can lag the create by one publish; re-read shortly
                  // after so the new row resolves to its real title.
                  setSessions(props.getSessions())
                  setTimeout(() => setSessions(props.getSessions()), 800)
                  flash(t('newSessionCreated'))
                }
              } catch (failure) {
                setError(failure.message)
              }
            },
            onCancel: () => setCreating(false),
          })
          : null,

        // Setter for the create form's session checkbox lives inside the form;
        // the page only supplies the creator.
        h('div', { style: S.board },
          COLUMNS.map(column => h(Column, {
            key: column.status,
            t,
            column,
            metrics,
            tasks: live.filter(task => task.status === column.status),
            sessions,
            editingId,
            dragId,
            onDropTask: (id) => act(
              () => props.call('task.move', { id, status: column.status }),
              () => setTasks(current => current.map(task =>
                task.id === id ? { ...task, status: column.status } : task)),
            ),
            onEdit: setEditingId,
            onSaveEdit: (id, patch) => act(
              () => props.call('task.update', { id, patch }),
              () => setEditingId(null),
            ),
            onCancelEdit: () => setEditingId(null),
            onRemove: (task, sessionIdsToArchive) => deleteTask(task, sessionIdsToArchive),
            onLink: (id, sessionId) => act(() => props.call('task.linkSession', { id, sessionId })),
            onUnlink: (id, sessionId) => act(() => props.call('task.unlinkSession', { id, sessionId })),
            onArchive: archiveTask,
            claimed,
            // Opens the root-mounted picker for one card.
            onRequestPicker: (taskId) => {
              const task = tasks.find(entry => entry.id === taskId)
              if (!task) return
              const list = Array.isArray(sessions) ? sessions : []
              const held = new Set(task.sessionIds)
              const claimedSet = new Set(claimed)
              setPicker({
                taskId,
                available: list.filter(row => !held.has(row.sessionId) && !claimedSet.has(row.sessionId)),
                takenByOthers: list.filter(row => !held.has(row.sessionId) && claimedSet.has(row.sessionId)),
              })
            },
            onRestore: (task) => restoreTask(task),
            onOpenSession: (sessionId) => {
              void props.openSession(sessionId).then((failure) => {
                if (failure) flash(t('cannotOpen') + ': ' + failure)
              })
            },
            setDragId: (id) => { dragId.current = id },
          }))),

        h('section', { style: S.archiveSection },
          h('button', {
            style: S.archiveToggle,
            onClick: () => setShowArchive(value => !value),
          },
          h('span', { style: { ...S.chevron, transform: showArchive ? 'rotate(90deg)' : 'none' } }, '▶'),
          h('span', null, t('colArchived')),
          h('span', { style: S.countPillMuted }, archived.length)),
          showArchive
            ? (archived.length === 0
              ? h('p', { style: S.archiveEmpty }, t('emptyArchive'))
              : h('div', { style: S.archiveList },
                archived.map(task => h(ArchivedCard, {
                  key: task.id,
                  t,
                  task,
                  sessions,
                  claimed,
                  onRestore: (target) => restoreTask(target),
                  onRemove: (target, sessionIdsToArchive) => deleteTask(target, sessionIdsToArchive),
                  onOpenSession: (sessionId) => {
                    void props.openSession(sessionId).then((failure) => {
                      if (failure) flash(t('cannotOpen') + ': ' + failure)
                    })
                  },
                }))))
            : null),

        // The session picker mounts here, at the board root — never inside a card.
        //
        // A card's :hover used to apply `transform: translateY(-1px)`, and a
        // transformed ancestor becomes the containing block for `position: fixed`
        // descendants. The full-viewport overlay therefore collapsed to the card's
        // own box; the pointer then fell outside it, hover was lost, the transform
        // cleared, the overlay expanded again — an oscillation that read as
        // constant screen flicker. Keeping the overlay outside every card removes
        // the failure mode for good, not just for this one rule.
        picker
          ? h(SessionPicker, {
            t,
            available: picker.available,
            takenByOthers: picker.takenByOthers,
            onConfirm: (sessionId) => {
              const taskId = picker.taskId
              setPicker(null)
              void linkSession(taskId, sessionId)
            },
            onClose: () => setPicker(null),
          })
          : null)
    }

    /**
     * Density picker: three tiers, plus a note when the panel is too narrow to
     * honour the chosen one.
     *
     * The highlight tracks `value` — the tier the user pressed — not `effective`,
     * the tier actually in use. Highlighting `effective` made the control look
     * broken: on a panel narrower than BOARD_MIN_WIDTH the board steps down a
     * tier, so pressing 舒适 lit 标准 and pressing 标准 lit 紧凑. A segmented
     * control must always show the selection; the downgrade is a separate fact,
     * so the note names the tier actually applied.
     */
    function DensitySwitch(props) {
      const { t, value, effective, autoDowngraded, onChange } = props
      return h('div', { style: S.densityGroup },
        h('span', { style: S.densityLabel }, t('density')),
        h('div', { style: S.densitySeg },
          DENSITIES.map(tier => h('button', {
            key: tier,
            style: tier === value ? S.densityOn : S.densityOff,
            className: tier === value ? undefined : 'kb-btn',
            onClick: () => onChange(tier),
            title: t(DENSITY_KEYS[tier]),
          }, t(DENSITY_KEYS[tier])))),
        autoDowngraded
          ? h('span', { style: S.densityNote, title: t('densityAutoHint') },
            t('densityAuto') + ' · ' + t(DENSITY_KEYS[effective]))
          : null)
    }

    function Column(props) {
      const { t, column, tasks, metrics } = props
      const m = metrics ?? DENSITY_METRICS.standard
      const [over, setOver] = React.useState(false)
      // Column padding and inner gaps follow the density tier so the whole board
      // tightens together rather than only the cards.
      const columnStyle = {
        ...S.column,
        // Horizontal padding stays on the section so the fixed header shares the
        // card inset; vertical spacing moves inside (header paddingBottom and the
        // scroll region's paddingTop) so the header can stay put.
        padding: '0 ' + horizontalPadding(m.columnPadding) + ' 0',
        gap: 0,
      }
      return h('section', {
        style: over ? { ...columnStyle, ...S.columnOver } : columnStyle,
        // Drag handlers stay on the whole column so dropping works anywhere in it,
        // including the fixed header.
        onDragOver: (event) => {
          event.preventDefault()
          if (!over) setOver(true)
        },
        onDragLeave: () => setOver(false),
        onDrop: (event) => {
          event.preventDefault()
          setOver(false)
          const id = event.dataTransfer.getData('text/plain') || props.dragId.current
          if (id) props.onDropTask(id)
        },
      },
      // Fixed header: the column identity must stay readable while its cards
      // scroll, otherwise a long column loses its label.
      h('div', { style: S.columnHeader },
        h('div', { style: S.columnHead },
          h('span', { style: { ...S.dot, background: column.accent } }),
          h('span', { style: S.columnTitle }, t(column.key)),
          h('span', { style: S.columnCount }, String(tasks.length))),
        // At compact density the hint is the first thing to go: it repeats the
        // column title in a sentence and costs a full line per column.
        m.showDesc ? h('p', { style: S.columnHint }, t(column.hint)) : null),
      // Only this region scrolls.
      h('div', { style: { ...S.columnScroll, gap: m.listGap }, className: 'kb-scroll' },
        h('div', { style: { ...S.cardList, gap: m.listGap } },
          tasks.length === 0
            ? h('div', { style: S.columnEmpty }, t('emptyColumn'))
            : tasks.map(task => h(Card, { ...props, key: task.id, t, column, task, metrics: m })))))
    }

    function Card(props) {
      const { t, task, sessions, column } = props
      const [archiving, setArchiving] = React.useState(false)
      const [deleting, setDeleting] = React.useState(false)

      if (props.editingId === task.id) {
        return h(EditCard, {
          t,
          task,
          onSave: (patch) => props.onSaveEdit(task.id, patch),
          onCancel: props.onCancelEdit,
        })
      }

      const linked = sessionRowsFor(task, sessions)
      // The picker's candidate lists are computed by BoardPage when it opens the
      // picker (see onRequestPicker). Computing them here as well meant two full
      // scans of every session per card per render, and the results were never
      // read — the card only needs `linked`.
      const accent = PRIORITY_COLORS[task.priority] ?? PRIORITY_COLORS.medium
      const m = props.metrics ?? DENSITY_METRICS.standard

      return h('article', {
        style: {
          ...S.card,
          borderLeft: '3px solid ' + accent,
          padding: m.cardPadding,
          gap: m.cardGap,
        },
        className: 'kb-card',
        draggable: !archiving && !deleting,
        onDragStart: (event) => {
          event.dataTransfer.setData('text/plain', task.id)
          event.dataTransfer.effectAllowed = 'move'
          props.setDragId(task.id)
        },
      },
      h('div', { style: S.cardTop },
        h('span', { style: S.cardBadges },
          h('span', { style: { ...S.priority, ...priorityTone(task.priority), fontSize: m.metaSize } },
            t(PRIORITY_KEYS[task.priority] ?? 'priorityMedium')),
          h('span', {
            style: {
              ...(task.kind === 'recurring' ? S.kindRecurring : S.kindOneoff),
              fontSize: m.metaSize,
            },
            title: task.kind === 'recurring' ? t('kindRecurring') : t('kindOneoff'),
          }, t(KIND_KEYS[task.kind] ?? 'kindOneoff')),
          // Why the card stopped. Without it, "paused" does not say whether the
          // user aborted, the model failed, or the process died.
          task.status === 'paused'
            ? h('span', {
              style: { ...pauseTone(task.pauseReason), fontSize: m.metaSize },
              title: t('pauseReasonHint'),
            }, t(PAUSE_LABELS[task.pauseReason]?.key ?? 'pauseSynthesized'))
            : null),
        h('code', { style: { ...S.taskId, fontSize: m.metaSize } }, task.id)),

      h('h3', { style: { ...S.cardTitle, fontSize: m.titleSize } }, task.title),

      // Compact density keeps only what a scan reads. The description and tags
      // stay one click away in the editor instead of costing three lines each.
      m.showDesc && task.description
        ? h('p', { style: { ...S.cardDesc, fontSize: m.descSize } }, task.description.length > 200
          ? task.description.slice(0, 200) + '…'
          : task.description)
        : null,

      m.showTags && task.tags.length > 0
        ? h('div', { style: S.tagRow }, task.tags.map(tag =>
          h('span', { key: tag, style: S.tag }, tag)))
        : null,

      h('div', { style: S.sessionBlock },
        h('div', { style: S.sessionRow },
          h('span', { style: { ...S.sessionLabel, fontSize: m.metaSize } },
            t('sessions'),
            h('span', { style: { ...S.badge, opacity: linked.length ? 1 : 0.5 } }, linked.length)),
          h('button', {
            style: S.tinyBtn,
            onClick: () => props.onRequestPicker(task.id),
            title: t('linkSession'),
          }, '+')),
        // Compact shows the count only; the per-session rows return at standard.
        !m.showSessionList
          ? null
          : linked.length === 0
            ? h('p', { style: S.muted }, t('noSession'))
            : linked.map(entry => h('div', { key: entry.sessionId, style: S.sessionChip },
              h('button', {
                style: S.sessionOpen, className: 'kb-session',
                onClick: () => props.onOpenSession(entry.sessionId),
                title: entry.sessionId,
              }, sessionTitle(entry, t)),
              h('button', {
                style: S.sessionRemove,
                onClick: () => props.onUnlink(task.id, entry.sessionId),
                title: t('unlink'),
              }, '×'))),
        ),

      archiving
        ? h(ArchivePrompt, {
          t,
          task,
          sessions,
          onConfirm: (sessionIds) => props.onArchive(task, sessionIds),
          onCancel: () => setArchiving(false),
        })
        : deleting
          ? h(DeletePrompt, {
            t,
            task,
            sessions,
            onConfirm: (sessionIds) => {
              setDeleting(false)
              props.onRemove(task, sessionIds)
            },
            onCancel: () => setDeleting(false),
          })
          : h('div', { style: S.cardFooter },
            h('span', { style: S.time }, relativeTime(task.updatedAt, t)),
            h('button', { style: S.tinyBtn, onClick: () => props.onEdit(task.id) }, t('edit')),
            h('button', { style: S.tinyBtn, onClick: () => setArchiving(true) }, t('archive')),
            h('button', { style: S.tinyDanger, onClick: () => setDeleting(true) }, t('remove'))),

      // Effort, shown only once there is something to show. Both numbers are
      // durations, not money: token pricing is deployment-specific and is not
      // invented here.
      (task.effort.aiMs > 0 || task.effort.humanMs > 0)
        ? h('div', { style: S.effortRow, title: t('effortHint') },
          h('span', { style: S.effortPill },
            h('span', { style: S.effortDot, background: T.accent }),
            t('effortAi') + ' ' + task.effortLabel.ai),
          h('span', { style: S.effortPill },
            h('span', { style: S.effortDot, background: T.ok }),
            t('effortHuman') + ' ' + task.effortLabel.human),
          // Prompt count is the one human number here that is observed rather than
          // inferred, so it leads.
          task.effort.userMessages > 0
            ? h('span', { style: S.effortPill, title: t('effortPromptsHint') },
              t('effortPrompts') + ' ' + task.effort.userMessages)
            : null,
          task.effort.breaks > 0
            ? h('span', { style: S.effortPillBreak, title: t('effortBreaksHint') },
              '⏸ ' + task.effort.breaks)
            : null,
          task.effort.inputTokens > 0
            ? h('span', { style: S.effortPillMuted }, formatTokens(task.effort.inputTokens + task.effort.outputTokens) + ' tok')
            : null)
        : null)
    }

    /** Compact duration for derived figures: 90500 → 1m, 5400000 → 1h 30m. */
    function formatDuration(ms) {
      const totalMinutes = Math.floor((Number.isFinite(ms) ? ms : 0) / 60000)
      if (totalMinutes < 60) return totalMinutes + 'm'
      const hours = Math.floor(totalMinutes / 60)
      return hours + 'h ' + String(totalMinutes % 60).padStart(2, '0') + 'm'
    }

    /** Compact token count: 1234 → 1.2k, 1234567 → 1.2M. */
    function formatTokens(count) {
      const n = Number.isFinite(count) ? count : 0
      if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
      return String(n)
    }

    /**
     * Archive confirmation for one card.
     *
     * Sessions are listed individually so the user archives exactly the ones they
     * mean, not "all of them" behind a single toggle. Nothing is pre-selected:
     * archiving a conversation is not reversible from the board.
     */
    function ArchivePrompt(props) {
      const { t, task, sessions } = props
      const [selected, setSelected] = React.useState([])
      const rows = sessionRowsFor(task, sessions)
      const toggle = (id) => setSelected(current =>
        current.includes(id) ? current.filter(x => x !== id) : [...current, id])

      return h('div', { style: S.archivePrompt },
        h('p', { style: S.archiveHint }, t('archiveHint')),
        rows.length === 0
          ? null
          : h(SessionChecklist, {
            t,
            rows,
            selected,
            onToggle: toggle,
            label: t('archiveWithSessions'),
          }),
        h('div', { style: S.archiveActions },
          h('button', {
            style: S.primaryBtn,
            className: 'kb-primary',
            onClick: () => props.onConfirm(selected),
          }, t('archiveTask')),
          h('button', { style: S.ghostBtn, onClick: props.onCancel }, t('cancel'))))
    }

    /**
     * Delete confirmation for one card.
     *
     * Deleting never archives a session unless one is ticked here. The list makes
     * that explicit: the default is "remove the card, keep every conversation".
     */
    function DeletePrompt(props) {
      const { t, task, sessions } = props
      const [selected, setSelected] = React.useState([])
      const rows = sessionRowsFor(task, sessions)
      const toggle = (id) => setSelected(current =>
        current.includes(id) ? current.filter(x => x !== id) : [...current, id])

      return h('div', { style: S.archivePrompt },
        h('p', { style: S.archiveHint }, t('deleteHint')),
        rows.length === 0
          ? null
          : h(SessionChecklist, {
            t,
            rows,
            selected,
            onToggle: toggle,
            label: t('deleteWithSessions'),
          }),
        h('div', { style: S.archiveActions },
          h('button', {
            style: S.dangerBtn,
            className: 'kb-danger',
            onClick: () => props.onConfirm(selected),
          }, t('confirmDelete')),
          h('button', { style: S.ghostBtn, onClick: props.onCancel }, t('cancel'))))
    }

    /** Soft fill + tinted text for a priority chip, matching the console pills. */
    function priorityTone(priority) {
      const map = {
        low: { background: '#f0f4f8', color: '#697386' },
        medium: { background: 'rgba(99, 91, 255, .1)', color: '#635bff' },
        high: { background: '#fef3d7', color: '#b54708' },
        critical: { background: '#ffe8e8', color: '#cb2431' },
      }
      return map[priority] ?? map.medium
    }

    /** Pause-cause pill; mirrors the Host's `pauseReason` vocabulary. */
    function pauseTone(reason) {
      const map = {
        aborted: { background: '#f0f4f8', color: '#697386' },
        synthesized: { background: '#f0f4f8', color: '#697386' },
        error: { background: '#ffe8e8', color: '#cb2431' },
        'max-tokens': { background: '#fef3d7', color: '#b54708' },
        interrupted: { background: '#fef3d7', color: '#b54708' },
      }
      const tone = map[reason] ?? map.synthesized
      return {
        ...S.priority,
        ...tone,
      }
    }

    /** Task's linked sessions resolved to display rows. */
    function sessionRowsFor(task, sessions) {
      const list = Array.isArray(sessions) ? sessions : []
      return task.sessionIds.map(id =>
        list.find(summary => summary.sessionId === id) ?? { sessionId: id })
    }

    /**
     * Multi-select list of a card's sessions.
     *
     * @param props.rows - resolved session rows.
     * @param props.selected - currently ticked ids.
     * @param props.onToggle - @param id - session to flip.
     */
    function SessionChecklist(props) {
      const { t, rows, selected } = props
      return h('div', { style: S.checkList },
        h('div', { style: S.checkListHead },
          h('span', null, props.label),
          selected.length > 0
            ? h('span', { style: S.checkCount }, t('selectedCount').replace('{n}', String(selected.length)))
            : null),
        rows.map(row => h('label', { key: row.sessionId, style: S.checkRow, className: 'kb-pick' },
          h('input', {
            type: 'checkbox',
            checked: selected.includes(row.sessionId),
            onChange: () => props.onToggle(row.sessionId),
          }),
          h('span', { style: S.checkLabel, title: row.sessionId }, sessionTitle(row, t)))))
    }

    /** Compact row for the archived section. */
    function ArchivedCard(props) {
      const { t, task, sessions } = props
      const [confirming, setConfirming] = React.useState(false)
      const linked = sessionRowsFor(task, sessions)

      if (confirming) {
        return h('div', { style: S.archivedRow, className: 'kb-row' },
          h(DeletePrompt, {
            t,
            task,
            sessions,
            onConfirm: (ids) => {
              setConfirming(false)
              props.onRemove(task, ids)
            },
            onCancel: () => setConfirming(false),
          }))
      }

      return h('div', { style: S.archivedRow, className: 'kb-row' },
        h('code', { style: S.taskId }, task.id),
        h('span', { style: S.archivedTitle }, task.title),
        h('span', { style: S.archivedMeta }, t('sessions') + ' ' + linked.length),
        h('span', { style: S.archivedMeta }, relativeTime(task.archivedAt ?? task.updatedAt, t)),
        h('button', { style: S.tinyBtn, onClick: () => props.onRestore(task) }, t('restore')),
        h('button', { style: S.tinyDanger, onClick: () => setConfirming(true) }, t('remove')))
    }

    /**
     * Session picker shown while linking a session to a card.
     *
     * Cards live in a narrow column, so an inline list was cramped and clipped.
     * This renders a fixed-position panel wide enough to read titles, with a
     * filter box — the previous 10px rows in a 150px box were hard to use.
     */
    function SessionPicker(props) {
      const { t, available, takenByOthers } = props
      const taken = Array.isArray(takenByOthers) ? takenByOthers : []
      const [query, setQuery] = React.useState('')

      const filtered = React.useMemo(() => {
        const q = query.trim().toLowerCase()
        const base = q === ''
          ? available
          : available.filter(row =>
            (row.title || '').toLowerCase().includes(q)
            || String(row.sessionId).toLowerCase().includes(q))
        // Most recently active first: with hundreds of sessions an unsorted
        // list buries the one the user just came from.
        return [...base]
          .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
          .slice(0, 200)
      }, [available, query])

      // Close on Escape and on any outside click, like a host-owned popover.
      React.useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') props.onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [props])

      return h('div', { style: S.pickerOverlay, onClick: props.onClose },
        h('div', {
          style: S.pickerPanel,
          onClick: (event) => event.stopPropagation(),
        },
        h('div', { style: S.pickerHead },
          h('span', { style: S.pickerTitle },
            t('linkSession'),
            h('span', { style: S.pickerCount }, String(available.length))),
          h('button', { style: S.pickerClose, onClick: props.onClose, title: t('close') }, '×')),
        h('input', {
          style: S.pickerSearch,
          className: 'kb-field',
          value: query,
          autoFocus: true,
          placeholder: t('searchSession'),
          onChange: (event) => setQuery(event.target.value),
        }),

        // ONE scroll container holds both groups. Two sibling scroll areas fought
        // over the panel height: the taken block had no shrink limit, so it pushed
        // past the panel while squeezing the selectable list to its minimum.
        h('div', { style: S.pickerList },
          filtered.length === 0
            ? h('p', { style: S.pickerEmpty },
              available.length === 0 ? t('noMoreSessions') : t('noMatch'))
            : filtered.map((row) => {
              const meta = metaLine(row, t)
              return h('button', {
              key: row.sessionId,
              style: S.pickerItem, className: 'kb-pick',
              title: row.sessionId,
              onClick: () => props.onConfirm(row.sessionId),
            },
            h('span', { style: S.pickerItemTitle }, row.title || shortSessionId(row.sessionId)),
            // Omit the span entirely when there is nothing to say: an empty one
            // still consumed a line and made rows look unevenly spaced.
              meta ? h('span', { style: S.pickerItemMeta }, meta) : null)
            }),

          // Say when the list was cut, otherwise searching appears broken for the
          // rows beyond the cap.
          available.length > filtered.length && query.trim() === ''
            ? h('div', { key: 'truncated', style: S.pickerMore },
              t('showingOf').replace('{shown}', String(filtered.length)).replace('{total}', String(available.length)))
            : null),

        // Sessions another card already holds, pinned below the scroller. Inside
        // it they sat past 200 rows and were effectively undiscoverable.
        taken.length === 0
          ? null
          : h('div', { key: 'taken-group', style: S.pickerTakenGroup },
            h('div', { style: S.pickerTakenHead },
              t('takenByOthers'),
              h('span', { style: S.pickerCount }, String(taken.length))),
            h('div', { style: S.pickerTakenScroll },
              taken.slice(0, 30).map(row => h('div', {
                key: row.sessionId,
                style: S.pickerTakenRow,
                title: row.sessionId,
              },
              h('span', { style: S.pickerItemTitle }, row.title || shortSessionId(row.sessionId)),
              h('span', { style: S.pickerTakenNote }, t('alreadyLinked')))),
              taken.length > 30
                ? h('div', { style: S.pickerTakenMore },
                  t('andMore').replace('{n}', String(taken.length - 30)))
                : null))))
    }

    /** Secondary line under a session title: run state, then directory. */
    function metaLine(row, t) {
      const parts = []
      if (row.running) parts.push(t('running'))
      if (row.cwd) {
        const base = row.cwd.split(/[\\/]/).filter(Boolean).pop()
        if (base) parts.push(base)
      }
      return parts.join(' · ')
    }

    function EditCard(props) {
      const { t, task } = props
      const [title, setTitle] = React.useState(task.title)
      const [description, setDescription] = React.useState(task.description)
      const [priority, setPriority] = React.useState(task.priority)
      const [kind, setKind] = React.useState(task.kind)

      return h('article', { style: { ...S.card, cursor: 'default' }, className: 'kb-card' },
        h('input', {
          style: S.input,
          className: 'kb-field',
          value: title,
          placeholder: t('titlePlaceholder'),
          onChange: (event) => setTitle(event.target.value),
        }),
        h('textarea', {
          style: { ...S.input, minHeight: 56, resize: 'vertical' },
          className: 'kb-field',
          value: description,
          placeholder: t('descPlaceholder'),
          onChange: (event) => setDescription(event.target.value),
        }),
        h('div', { style: S.createRow },
          h('select', {
            style: { ...S.input, flex: 1 },
            className: 'kb-field',
            value: priority,
            onChange: (event) => setPriority(event.target.value),
          }, PRIORITIES.map(key => h('option', { key, value: key }, t(PRIORITY_KEYS[key])))),
          h('select', {
            style: { ...S.input, flex: 1 },
            className: 'kb-field',
            value: kind,
            title: t('kindLabel'),
            onChange: (event) => setKind(event.target.value),
          }, KINDS.map(key => h('option', { key, value: key }, t(KIND_KEYS[key]))))),
        h('div', { style: S.cardFooter },
          h('button', {
            style: S.primaryBtn,
            className: 'kb-primary',
            onClick: () => {
              if (title.trim() === '') return
              props.onSave({ title: title.trim(), description, priority, kind })
            },
          }, t('save')),
          h('button', { style: S.ghostBtn, onClick: props.onCancel }, t('cancel'))))
    }

    function CreateForm(props) {
      const { t } = props
      // Defensive defaults: a missing collection must degrade the picker, never
      // throw, because a throwing component blanks the whole slot entry.
      const workspaces = Array.isArray(props.workspaces) ? props.workspaces : []
      const sessions = Array.isArray(props.sessions) ? props.sessions : []
      // Default to the workspace the newest session lives in, so the common case
      // needs no interaction; the select stays available when it guesses wrong.
      const initialWorkspace = React.useMemo(
        () => guessWorkspace(workspaces, sessions),
        [workspaces, sessions],
      )
      const [workspaceId, setWorkspaceId] = React.useState('')
      const [title, setTitle] = React.useState('')
      const [description, setDescription] = React.useState('')
      const [priority, setPriority] = React.useState('medium')
      const [status, setStatus] = React.useState('todo')
      const [kind, setKind] = React.useState('oneoff')
      const [withSession, setWithSession] = React.useState(true)
      const [showWorkspacePicker, setShowWorkspacePicker] = React.useState(false)
      const [busy, setBusy] = React.useState(false)

      // `useState` captures its initial value on the first render only, so an
      // empty catalog at mount would pin the selection to '' forever and the
      // session would be created with no `cwd`. Derive the effective id from the
      // live list instead: the explicit choice wins, otherwise the guess is used.
      const effectiveWorkspaceId = workspaceId !== ''
        ? workspaceId
        : (initialWorkspace ? initialWorkspace.workspaceId : '')
      const chosen = workspaces.find(space => space.workspaceId === effectiveWorkspaceId) ?? initialWorkspace

      const submit = async () => {
        if (title.trim() === '' || busy) return
        setBusy(true)
        try {
          await props.onCreate(
            { title: title.trim(), description, priority, status, kind },
            withSession,
            chosen,
          )
        } finally {
          setBusy(false)
        }
      }

      return h('div', { style: S.createForm },
        h('div', { style: S.createTitle }, t('newTask')),
        h('input', {
          style: S.input,
          className: 'kb-field',
          value: title,
          autoFocus: true,
          placeholder: t('titlePlaceholder'),
          onChange: (event) => setTitle(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Enter') void submit() },
        }),
        h('textarea', {
          style: { ...S.input, minHeight: 52, resize: 'vertical' },
          className: 'kb-field',
          value: description,
          placeholder: t('descPlaceholder'),
          onChange: (event) => setDescription(event.target.value),
        }),
        h('div', { style: S.createRow },
          h('select', {
            style: { ...S.input, width: 120 },
            className: 'kb-field',
            value: status,
            onChange: (event) => setStatus(event.target.value),
          }, COLUMNS.map(column => h('option', { key: column.status, value: column.status }, t(column.key)))),
          h('select', {
            style: { ...S.input, width: 120 },
            className: 'kb-field',
            value: priority,
            onChange: (event) => setPriority(event.target.value),
          }, PRIORITIES.map(key => h('option', { key, value: key }, t(PRIORITY_KEYS[key])))),
          h('select', {
            style: { ...S.input, width: 130 },
            className: 'kb-field',
            value: kind,
            title: t('kindLabel'),
            onChange: (event) => setKind(event.target.value),
          }, KINDS.map(key => h('option', { key, value: key }, t(KIND_KEYS[key]))))),

        // Session creation needs an explicit workspace: without it the Host picks
        // a directory the user never chose, and the card then shows a project
        // name (such as "cicd") that has nothing to do with their intent.
        h('label', { style: S.checkboxRow, title: t('createWithSessionHint') },
          h('input', {
            type: 'checkbox',
            checked: withSession,
            onChange: (event) => setWithSession(event.target.checked),
          }),
          t('createWithSession')),

        // The workspace is derived from the session on screen, so the common path
        // needs no decision. The picker stays one click away for the case where
        // the task belongs to a different workspace.
        withSession
          ? h('div', { style: S.workspaceRow },
            h('span', { style: S.workspaceLabel }, t('workspace')),
            workspaces.length === 0
              ? h('span', { style: S.muted }, t('noWorkspace'))
              : (showWorkspacePicker
                ? h('select', {
                  style: { ...S.input, flex: 1, minWidth: 180 },
                  className: 'kb-field',
                  value: effectiveWorkspaceId,
                  onChange: (event) => setWorkspaceId(event.target.value),
                  title: chosen ? chosen.path : '',
                }, workspaces.map(space => h('option', {
                  key: space.workspaceId,
                  value: space.workspaceId,
                }, space.title)))
                : h('span', { style: S.workspaceChosen }, chosen ? chosen.title : t('noWorkspace'))),
            workspaces.length > 1
              ? h('button', {
                style: S.linkBtn,
                onClick: () => setShowWorkspacePicker(value => !value),
              }, showWorkspacePicker ? t('done') : t('change'))
              : null,
            chosen ? h('code', { style: S.workspacePath, title: chosen.path }, chosen.path) : null)
          : null,

        h('div', { style: S.createActions },
          h('button', {
            style: busy ? { ...S.primaryBtn, opacity: 0.6 } : S.primaryBtn,
            onClick: () => { void submit() },
          }, busy ? t('creatingSession') : t('create')),
          h('button', { style: S.ghostBtn, onClick: props.onCancel }, t('cancel'))))
    }

    /** Sidebar launcher glyph: three stacked cards. */
    function PanelIcon(props) {
      const size = props.size ?? 18
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 3, y: 4, width: 6, height: 7, rx: 1.4 }),
      h('rect', { x: 3, y: 14, width: 6, height: 6, rx: 1.4 }),
      h('rect', { x: 12, y: 4, width: 9, height: 16, rx: 1.4 }))
    }

    /** Session header chip naming the tasks this session belongs to. */
    function SessionTaskChip(props) {
      const t = props.t ?? identityT
      const sessionId = props.sessionId
      const [tasks, setTasks] = React.useState([])

      React.useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        const load = () => {
          props.call('session.tasks', { sessionId })
            .then((result) => { if (alive) setTasks(result.tasks ?? []) })
            .catch(() => { /* the chip is optional decoration */ })
        }
        load()
        const timer = setInterval(load, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [props, sessionId])

      if (tasks.length === 0) return null
      const active = tasks.filter(task => task.status !== 'archived')
      if (active.length === 0) return null
      const first = active[0]
      const label = active.length === 1
        ? t('chip') + ' · ' + first.id
        : t('chip') + ' · ' + first.id + ' +' + (active.length - 1)
      return h('button', {
        style: S.headerChip, className: 'kb-chip',
        onClick: () => props.openBoard(),
        title: active.map(task => task.id + ' ' + task.title).join('\n'),
      }, label)
    }

    // ------------------------------------------------------------------- styles

    /**
     * Interaction states. Inline styles cannot express :hover or :focus, and this
     * design leans on them: cards lift, buttons gain a shadow, fields glow. One
     * <style> element owns them, so unmounting the board removes them again.
     */
    const CANVAS_CSS = `
      /* No transform here on purpose. A transformed ancestor becomes the containing
         block for position:fixed descendants, so the hover lift collapsed the
         session-picker overlay from full-viewport to card-sized and made the popup
         flicker on every hover change. Depth comes from the shadow alone. */
      .kb-card { transition: box-shadow .14s ease, border-color .14s ease; }
      .kb-card:hover {
        border-color: #d5dde6;
        box-shadow: 0 2px 5px -1px rgba(50,50,93,.16), 0 1px 3px -1px rgba(0,0,0,.08);
      }
      .kb-btn { transition: box-shadow .14s ease, border-color .14s ease, color .14s ease, background .14s ease; }
      .kb-btn:hover { color: #0a2540; border-color: #d5dde6; box-shadow: 0 2px 5px -1px rgba(50,50,93,.16); }
      .kb-primary { transition: background .14s ease, box-shadow .14s ease; }
      .kb-primary:hover { background: #7a73ff; }
      .kb-primary:disabled { opacity: .6; cursor: default; }
      .kb-danger:hover { border-color: #f3c9cc; box-shadow: 0 2px 5px -1px rgba(50,50,93,.12); }
      .kb-session:hover { border-color: #635bff; color: #635bff; box-shadow: 0 0 0 3px rgba(99,91,255,.10); }
      .kb-pick:hover { background: #f6f9fc; border-color: #e6ebf1; }
      .kb-field:focus {
        outline: none; border-color: #635bff;
        box-shadow: 0 0 0 3px rgba(99,91,255,.14);
      }
      .kb-chip:hover { background: #e6ebf1; color: #0a2540; }
      .kb-row:hover { background: #fafcfe; }
      .kb-scroll::-webkit-scrollbar { width: 10px; height: 10px; }
      .kb-scroll::-webkit-scrollbar-track { background: transparent; }
      .kb-scroll::-webkit-scrollbar-thumb {
        background: rgba(135,146,162,.34); border-radius: 6px;
        border: 2px solid transparent; background-clip: content-box;
      }
    `

    /**
     * Style table. Mirrors the NeoOps/Stripe console: near-white canvas, opaque
     * white cards on hairline borders, navy type, one Blurple accent, and soft
     * two-layer shadows instead of grey borders.
     */
    const S = {
      densityGroup: {
        display: 'flex', alignItems: 'center', gap: 7,
      },
      densityLabel: {
        fontSize: 11, fontWeight: 600, color: T.pillText, letterSpacing: '.01em',
      },
      densitySeg: {
        display: 'inline-flex', alignItems: 'center', padding: 2, gap: 2,
        borderRadius: 7, border: '1px solid ' + T.line, background: T.panelSoft,
      },
      densityOff: {
        font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        padding: '4px 10px', borderRadius: 5, border: 'none',
        background: 'transparent', color: T.muted, fontWeight: 500,
      },
      densityOn: {
        font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        padding: '4px 10px', borderRadius: 5, border: '1px solid ' + T.line,
        background: T.panel, color: T.text, fontWeight: 600,
        boxShadow: '0 1px 2px ' + T.shadowSoft,
      },
      densityNote: {
        fontSize: 10.5, color: T.warn, background: T.warnBg,
        padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap',
      },
      filterBar: {
        display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap',
      },
      filterIdle: {
        display: 'inline-flex', alignItems: 'center', gap: 7, font: 'inherit',
        fontSize: 12, fontWeight: 500, cursor: 'pointer', padding: '6px 12px',
        borderRadius: 6, border: '1px solid ' + T.line, background: T.panel,
        color: T.muted, letterSpacing: '-.006em',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
      },
      filterActive: {
        display: 'inline-flex', alignItems: 'center', gap: 7, font: 'inherit',
        fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: '6px 12px',
        borderRadius: 6, border: '1px solid ' + T.accent,
        background: 'rgba(99, 91, 255, .08)', color: T.accent,
        letterSpacing: '-.006em',
      },
      filterCount: {
        fontSize: 10.5, fontWeight: 600, padding: '0 6px', borderRadius: 4,
        background: T.pillBg, color: T.pillText,
      },
      filterCountActive: {
        fontSize: 10.5, fontWeight: 600, padding: '0 6px', borderRadius: 4,
        background: 'rgba(99, 91, 255, .16)', color: T.accent,
      },
      cardBadges: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' },
      kindOneoff: {
        fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 4,
        background: T.pillBg, color: T.pillText, letterSpacing: '.01em',
      },
      kindRecurring: {
        fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 4,
        background: 'rgba(99, 91, 255, .1)', color: T.accent, letterSpacing: '.01em',
      },
      dangerBtn: {
        font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer',
        padding: '7px 15px', borderRadius: 6, border: '1px solid #f3c9cc',
        background: '#fff', color: T.bad, letterSpacing: '-.006em',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
      },
      checkList: {
        display: 'flex', flexDirection: 'column', gap: 3, padding: 8,
        borderRadius: 6, background: T.panelSoft, border: '1px solid ' + T.line,
        maxHeight: 190, overflowY: 'auto',
      },
      checkListHead: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        fontSize: 11, fontWeight: 600, color: T.pillText, letterSpacing: '.01em',
        paddingBottom: 4,
      },
      checkCount: {
        fontSize: 10.5, fontWeight: 600, padding: '1px 7px', borderRadius: 4,
        background: 'rgba(99, 91, 255, .1)', color: T.accent,
      },
      checkRow: {
        display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
        padding: '4px 6px', borderRadius: 5, fontSize: 11.5, color: T.text,
      },
      checkLabel: {
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      pickerTakenGroup: {
        display: 'flex', flexDirection: 'column', gap: 2,
        paddingTop: 8, borderTop: '1px solid ' + T.line,
        flexShrink: 0, maxHeight: 168, minHeight: 0,
      },
      pickerTakenScroll: {
        display: 'flex', flexDirection: 'column', gap: 2,
        overflowY: 'auto', minHeight: 0,
      },
      pickerTakenMore: {
        fontSize: 10.5, color: T.headText, padding: '4px 10px',
      },
      pickerTakenHead: {
        display: 'flex', alignItems: 'center', gap: 7,
        fontSize: 10.5, fontWeight: 600, color: T.headText,
        letterSpacing: '.04em', textTransform: 'uppercase', paddingBottom: 4,
        flexShrink: 0,
      },
      pickerTakenRow: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 8, padding: '6px 10px', borderRadius: 6, opacity: 0.6,
        background: T.panelSoft,
      },
      pickerTakenNote: { fontSize: 10, color: T.headText, flexShrink: 0 },
      page: {
        display: 'flex', flexDirection: 'column', gap: 16, height: '100%',
        padding: '22px 24px 20px', overflow: 'hidden', boxSizing: 'border-box',
        // The board is the flex child that scrolls; the header must not shrink.
        minWidth: 0,
        background: T.bg,
        color: T.muted,
        WebkitFontSmoothing: 'antialiased',
      },

      // ---- header ----
      header: {
        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
        gap: 16, flexWrap: 'wrap',
      },
      titleGroup: { display: 'flex', flexDirection: 'column', gap: 4 },
      title: {
        margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '-.018em',
        color: T.text, display: 'flex', alignItems: 'center', gap: 9,
      },
      subtitle: { margin: 0, fontSize: 12.5, color: T.muted, letterSpacing: '-.006em' },
      countPill: {
        fontSize: 11.5, fontWeight: 600, padding: '2px 9px', borderRadius: 4,
        background: 'rgba(99, 91, 255, .1)', color: T.accent,
      },
      countPillMuted: {
        fontSize: 11.5, fontWeight: 500, padding: '2px 9px', borderRadius: 4,
        background: T.pillBg, color: T.pillText,
      },
      headerActions: { display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' },

      // ---- board ----
      board: {
        // One track per column. A hard-coded track count wraps the surplus column
        // onto a second row, which `overflowY: hidden` then clips.
        display: 'grid',
        gridTemplateColumns: 'repeat(' + COLUMNS.length + ', minmax(' + COLUMN_MIN_WIDTH + 'px, 1fr))',
        gap: BOARD_GAP, flex: 1, minHeight: 0,
        // The page clips its overflow, so a narrow panel used to cut the last
        // column off with no way to reach it. Scrolling keeps every column
        // reachable; the columns themselves stay fixed at their minimum.
        overflowX: 'auto', overflowY: 'hidden',
      },
      column: {
        display: 'flex', flexDirection: 'column', gap: 0, minHeight: 0,
        borderRadius: 8, background: T.panel,
        border: '1px solid ' + T.line,
        boxShadow: '0 2px 5px -1px ' + T.shadow + ', 0 1px 3px -1px rgba(0, 0, 0, .08)',
        // The column itself must not scroll: only `columnScroll` does, so the
        // header can stay put.
        overflow: 'hidden',
        transition: 'box-shadow .14s ease, border-color .14s ease',
      },
      columnHeader: {
        display: 'flex', flexDirection: 'column', gap: 4,
        flexShrink: 0,
        // Top inset lives here now that the section has no vertical padding.
        paddingTop: 13, paddingBottom: 9,
      },
      columnScroll: {
        display: 'flex', flexDirection: 'column',
        flex: '1 1 auto', minHeight: 0, overflowY: 'auto',
        // Faint separator so the cards clearly begin under the fixed header.
        borderTop: '1px solid ' + T.lineSoft,
        paddingTop: 9, paddingBottom: 12,
      },
      columnOver: {
        borderColor: T.accent,
        boxShadow: '0 0 0 3px ' + T.focusRing + ', 0 2px 5px -1px ' + T.shadow,
      },
      columnHead: { display: 'flex', alignItems: 'center', gap: 8 },
      dot: { width: 7, height: 7, borderRadius: '50%', flexShrink: 0 },
      columnTitle: {
        fontSize: 13, fontWeight: 600, letterSpacing: '-.01em',
        color: T.text, flex: 1,
      },
      columnCount: {
        fontSize: 11, fontWeight: 600, color: T.pillText,
        background: T.pillBg, padding: '1px 8px', borderRadius: 4,
        minWidth: 22, textAlign: 'center',
      },
      columnHint: {
        margin: 0, fontSize: 11, color: T.headText, letterSpacing: '.01em',
        paddingBottom: 2,
      },
      cardList: { display: 'flex', flexDirection: 'column', gap: 9 },
      columnEmpty: {
        padding: '22px 12px', borderRadius: 8, textAlign: 'center', fontSize: 11.5,
        color: T.headText, background: T.panelSoft,
        border: '1px dashed ' + T.line,
      },

      // ---- card ----
      card: {
        display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 13px',
        borderRadius: 8, cursor: 'grab', background: T.panel,
        border: '1px solid ' + T.line,
        boxShadow: '0 1px 2px ' + T.shadowSoft,
        transition: 'box-shadow .14s ease, border-color .14s ease',
      },
      cardTop: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      taskId: {
        fontSize: 10.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        color: T.headText, letterSpacing: '.02em',
      },
      priority: {
        fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 4,
        border: 'none', letterSpacing: '.01em',
      },
      cardTitle: {
        margin: 0, fontSize: 13.5, fontWeight: 600, lineHeight: 1.45,
        letterSpacing: '-.01em', color: T.text, wordBreak: 'break-word',
      },
      cardDesc: {
        margin: 0, fontSize: 12, lineHeight: 1.55, letterSpacing: '-.004em',
        color: T.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      },
      tagRow: { display: 'flex', flexWrap: 'wrap', gap: 5 },
      tag: {
        fontSize: 10.5, padding: '2px 8px', borderRadius: 4,
        background: T.pillBg, color: T.pillText, fontWeight: 500,
      },

      // ---- session block ----
      sessionBlock: {
        display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 9,
        borderTop: '1px solid ' + T.lineSoft,
      },
      sessionRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
      sessionLabel: {
        fontSize: 11, fontWeight: 600, color: T.pillText,
        display: 'flex', alignItems: 'center', gap: 6,
        letterSpacing: '.01em',
      },
      badge: {
        fontSize: 10.5, fontWeight: 600, padding: '1px 7px', borderRadius: 4,
        background: T.pillBg, color: T.pillText,
      },
      sessionChip: { display: 'flex', alignItems: 'center', gap: 4 },
      sessionOpen: {
        flex: 1, textAlign: 'left', font: 'inherit', fontSize: 11.5, cursor: 'pointer',
        padding: '5px 9px', borderRadius: 6, border: '1px solid ' + T.line,
        background: T.panelSoft, color: T.text,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        transition: 'border-color .14s ease, color .14s ease, box-shadow .14s ease',
      },
      sessionRemove: {
        font: 'inherit', fontSize: 12, lineHeight: 1, cursor: 'pointer',
        padding: '3px 6px', borderRadius: 5, border: 'none',
        background: 'transparent', color: T.headText,
      },
      muted: { margin: 0, fontSize: 11, color: T.headText },
      cardFooter: {
        display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end',
        paddingTop: 4,
      },
      effortRow: {
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
        paddingTop: 6, marginTop: 2, borderTop: '1px dashed ' + T.lineSoft,
      },
      effortPill: {
        display: 'inline-flex', alignItems: 'center', gap: 4,
        fontSize: 10.5, color: T.pillText, fontWeight: 500,
        padding: '1px 6px', borderRadius: 4, background: T.pillBg,
      },
      effortPillMuted: {
        fontSize: 10, color: T.headText, fontWeight: 500,
        padding: '1px 6px', borderRadius: 4, background: T.panelSoft,
        marginLeft: 'auto',
      },
      effortPillBreak: {
        display: 'inline-flex', alignItems: 'center', gap: 3,
        fontSize: 10, color: T.warn, fontWeight: 600,
        padding: '1px 6px', borderRadius: 4, background: T.warnBg,
      },
      effortDot: { width: 5, height: 5, borderRadius: '50%', display: 'inline-block' },
      stats: {
        display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
        padding: '8px 14px', borderRadius: 8, background: T.panel,
        border: '1px solid ' + T.line,
        boxShadow: '0 1px 2px ' + T.shadowSoft,
      },
      statItem: { display: 'flex', alignItems: 'baseline', gap: 5 },
      statValue: { fontSize: 13.5, fontWeight: 600, color: T.text, letterSpacing: '-.01em' },
      statLabel: { fontSize: 10.5, color: T.headText, letterSpacing: '.01em' },
      statDivider: { width: 1, height: 16, background: T.line, flexShrink: 0 },
      time: {
        marginRight: 'auto', fontSize: 10.5, color: T.headText, letterSpacing: '.01em',
      },

      // ---- archive ----
      archivePrompt: {
        display: 'flex', flexDirection: 'column', gap: 8, padding: 11, borderRadius: 8,
        background: T.panelSoft, border: '1px solid ' + T.line, marginTop: 4,
      },
      archiveHint: {
        margin: 0, fontSize: 11.5, lineHeight: 1.55, color: T.muted,
      },
      archiveActions: { display: 'flex', gap: 7, justifyContent: 'flex-end' },
      checkboxRow: {
        display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5,
        color: T.muted, cursor: 'pointer', userSelect: 'none',
      },

      // ---- buttons ----
      tinyBtn: {
        font: 'inherit', fontSize: 11, fontWeight: 500, cursor: 'pointer',
        padding: '4px 9px', borderRadius: 6, border: '1px solid ' + T.line,
        background: T.panel, color: T.muted, letterSpacing: '-.006em',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
        transition: 'box-shadow .14s ease, border-color .14s ease, color .14s ease',
      },
      tinyDanger: {
        font: 'inherit', fontSize: 11, fontWeight: 500, cursor: 'pointer',
        padding: '4px 9px', borderRadius: 6, border: '1px solid ' + T.badBg,
        background: T.panel, color: T.bad,
        transition: 'box-shadow .14s ease, border-color .14s ease',
      },
      ghostBtn: {
        font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer',
        padding: '7px 14px', borderRadius: 6, border: '1px solid ' + T.line,
        background: T.panel, color: T.muted, letterSpacing: '-.006em',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
        transition: 'box-shadow .14s ease, border-color .14s ease, color .14s ease',
      },
      primaryBtn: {
        font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer',
        padding: '7px 15px', borderRadius: 6, border: '1px solid ' + T.accent,
        background: T.accent, color: '#fff', letterSpacing: '-.006em',
        boxShadow: '0 2px 5px -1px rgba(50, 50, 93, .25), 0 1px 3px -1px rgba(0, 0, 0, .2)',
        transition: 'background .14s ease, box-shadow .14s ease',
      },
      linkBtn: {
        font: 'inherit', fontSize: 11.5, cursor: 'pointer', padding: '3px 7px',
        borderRadius: 5, border: 'none', background: 'transparent',
        color: T.accent, fontWeight: 500,
      },

      // ---- inputs ----
      input: {
        font: 'inherit', fontSize: 12.5, padding: '8px 11px', borderRadius: 6, width: '100%',
        border: '1px solid ' + T.line, background: '#fff', color: T.text,
        boxSizing: 'border-box',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
        transition: 'border-color .14s ease, box-shadow .14s ease',
      },
      createForm: {
        display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 8,
        background: T.panel, border: '1px solid ' + T.line,
        boxShadow: '0 2px 5px -1px ' + T.shadow + ', 0 1px 3px -1px rgba(0, 0, 0, .08)',
      },
      createTitle: {
        fontSize: 13, fontWeight: 600, color: T.text, letterSpacing: '-.01em',
      },
      createRow: { display: 'flex', gap: 9, alignItems: 'center', flexWrap: 'wrap' },
      createActions: { display: 'flex', gap: 9, justifyContent: 'flex-end' },
      workspaceRow: { display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' },
      workspaceLabel: {
        fontSize: 11.5, fontWeight: 600, color: T.pillText, flexShrink: 0,
        letterSpacing: '.01em',
      },
      workspaceChosen: {
        fontSize: 12, fontWeight: 600, color: T.text,
        padding: '5px 10px', borderRadius: 6,
        background: T.panelSoft, border: '1px solid ' + T.line,
      },
      workspacePath: {
        fontSize: 10.5, color: T.headText, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 300,
      },

      // ---- feedback ----
      error: {
        fontSize: 11.5, color: T.bad, maxWidth: 340, overflow: 'hidden',
        textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        background: T.badBg, padding: '3px 9px', borderRadius: 4,
      },
      notice: {
        fontSize: 11.5, color: T.ok, background: T.okBg,
        padding: '3px 9px', borderRadius: 4,
      },
      crash: {
        display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start',
        padding: 24, margin: '48px auto', maxWidth: 640, borderRadius: 8,
        background: T.panel, border: '1px solid ' + T.badBg,
        boxShadow: '0 2px 5px -1px ' + T.shadow,
      },
      crashTitle: { fontSize: 14, fontWeight: 600, color: T.bad },
      crashMessage: {
        fontSize: 11.5, color: T.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      },
      headerChip: {
        font: 'inherit', fontSize: 10.5, fontWeight: 500, cursor: 'pointer',
        padding: '3px 9px', borderRadius: 4, border: 'none',
        background: T.pillBg, color: T.pillText,
        transition: 'background .14s ease, color .14s ease',
      },

      // ---- archive section ----
      archiveSection: {
        display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 6,
        borderTop: '1px solid ' + T.line,
      },
      archiveToggle: {
        display: 'flex', alignItems: 'center', gap: 9, font: 'inherit', fontSize: 12.5,
        fontWeight: 600, cursor: 'pointer', padding: '4px 0', border: 'none',
        background: 'transparent', color: T.muted, textAlign: 'left',
        letterSpacing: '-.01em',
      },
      chevron: {
        fontSize: 9, display: 'inline-block', transition: 'transform .15s ease',
        color: T.headText,
      },
      archiveEmpty: {
        margin: 0, fontSize: 11.5, color: T.headText, paddingLeft: 18,
      },
      archiveList: {
        display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 170, overflowY: 'auto',
      },
      archivedRow: {
        display: 'flex', alignItems: 'center', gap: 11, padding: '8px 12px',
        borderRadius: 6, background: T.panel, border: '1px solid ' + T.line,
        boxShadow: '0 1px 2px ' + T.shadowSoft,
      },
      archivedTitle: {
        flex: 1, fontSize: 12, color: T.muted,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        textDecoration: 'line-through', textDecorationColor: 'rgba(135, 146, 162, .6)',
      },
      archivedMeta: { fontSize: 10.5, color: T.headText },

      // ---- session picker ----
      pickerOverlay: {
        position: 'fixed', inset: 0, zIndex: 60, background: T.scrim,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
      },
      pickerPanel: {
        width: 'min(560px, 92vw)', maxHeight: 'min(620px, 82vh)',
        display: 'flex', flexDirection: 'column', gap: 12, padding: 18, minHeight: 0,
        borderRadius: 10, background: T.panel,
        border: '1px solid ' + T.line,
        boxShadow: '0 8px 20px -6px rgba(50, 50, 93, .22), 0 3px 8px -3px rgba(0, 0, 0, .14)',
      },
      pickerHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
      pickerCount: {
        fontSize: 10.5, fontWeight: 600, padding: '1px 7px', borderRadius: 4,
        background: T.pillBg, color: T.pillText, marginLeft: 7,
        verticalAlign: 'middle',
      },
      pickerMore: {
        fontSize: 10.5, color: T.headText, padding: '8px 10px',
        textAlign: 'center', flexShrink: 0,
      },
      pickerTitle: {
        fontSize: 14.5, fontWeight: 600, color: T.text, letterSpacing: '-.018em',
      },
      pickerClose: {
        font: 'inherit', fontSize: 17, lineHeight: 1, cursor: 'pointer',
        padding: '2px 9px', borderRadius: 6, border: 'none',
        background: 'transparent', color: T.headText,
      },
      pickerSearch: {
        font: 'inherit', fontSize: 13, padding: '9px 12px', borderRadius: 6, width: '100%',
        border: '1px solid ' + T.line, background: '#fff', color: T.text,
        boxSizing: 'border-box',
        boxShadow: '0 1px 2px ' + T.shadowSoft,
        // Override the UA focus ring so the Blurple ring from .kb-field shows.
        outline: 'none',
      },
      pickerList: {
        display: 'flex', flexDirection: 'column', gap: 2,
        // The single scroll region. It must shrink (minHeight 0) so the panel's
        // maxHeight is respected instead of the content pushing it open.
        overflowY: 'auto', minHeight: 0, flex: '1 1 auto',
      },
      pickerItem: {
        display: 'flex', flexDirection: 'column', gap: 3, textAlign: 'left',
        font: 'inherit', cursor: 'pointer', padding: '9px 11px', borderRadius: 6,
        border: '1px solid transparent', background: 'transparent',
        color: T.text, transition: 'background .12s ease, border-color .12s ease',
      },
      pickerItemTitle: {
        fontSize: 12.5, fontWeight: 500, letterSpacing: '-.006em',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      pickerItemMeta: {
        fontSize: 10.5, color: T.headText,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      pickerEmpty: {
        margin: 0, padding: '24px 0', textAlign: 'center',
        fontSize: 12, color: T.headText,
      },
    }

    // --------------------------------------------------------------------- plugin

    return {
      // `locale` is required, not optional: cordis only resolves a declared service
      // before apply() runs. Without it the registration below was skipped and every
      // lookup degraded to a raw key. `slots` renders; `locale` translates.
      inject: ['slots', 'locale'],
      apply(ctx) {
        // Reads the active locale on every call, so the sidebar label and the panel
        // never disagree about the language.
        const boundT = ctx.locale.bind(NS)

        ctx.effect(() => ctx.locale.register(NS, COPY), 'dsh-kanban: locale')

        ctx.slots.inject('main', function* () {
          yield ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({
              call: rpc,
              getSessions: () => snapshotSessions(ctx),
              openSession: (sessionId) => openSession(ctx, sessionId),
              createSession: (cwd) => createSession(ctx, cwd),
              renameSession: (sessionId, title) => renameSession(ctx, sessionId, title),
              seedSession: (sessionId, text) => seedSession(ctx, sessionId, text),
              getWorkspaces: () => snapshotWorkspaces(ctx),
              archiveSession: (sessionId) => archiveSession(ctx, sessionId),
              unarchiveSession: (sessionId) => unarchiveSession(ctx, sessionId),
              getArchivedSessionIds: () => archivedSessionIds(ctx),
            }),
          }, SafeBoardPage)
        })

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 0,
          label: () => boundT('panel'),
          locale: NS,
        }, PanelIcon))

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'dsh-kanban.task-chip',
          order: 40,
          locale: NS,
          inject: (sessionId) => ({
            call: rpc,
            sessionId,
            openBoard: () => {
              const layout = ctx.get('layout')
              if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(PANEL_ID)
            },
          }),
        }, SessionTaskChip))
      },
    }
  },
})
