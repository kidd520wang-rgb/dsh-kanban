/**
 * Host half of the kanban board bundle.
 *
 * Owns task persistence and the Client RPC route. The board is a single global
 * document under `$DSH_HOME/data/dsh-kanban/board.json`, deliberately outside
 * any session log: tasks outlive sessions and are not a conversation record.
 *
 * The Client reaches these methods over `POST /plugins/dsh-kanban/rpc` with a
 * `{ method, args }` JSON body. This route is registered on `webServer` the
 * same way shipped packages register their own exact routes.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const ROUTE = '/plugins/dsh-kanban/rpc'
const BOARD_VERSION = 2

/**
 * Board columns, in render order. `archived` is terminal and read-only-ish.
 *
 * `paused` sits after `review`: a turn that ended for any reason other than
 * normal completion (aborted, errored, truncated, or crash-interrupted) did not
 * produce a deliverable, so it belongs next to "awaiting review" rather than in
 * it.
 */
const STATUSES = ['todo', 'in_progress', 'review', 'paused', 'done', 'archived']

/** Statuses a card may be moved into by dragging. */
const DRAGGABLE_STATUSES = ['todo', 'in_progress', 'review', 'paused', 'done']

/**
 * Why a card is paused, mirrored from the `turn/end` reason that moved it there.
 * `synthesized` marks a pause detected during startup reconciliation rather than
 * from a live event.
 */
const PAUSE_REASONS = ['aborted', 'error', 'max-tokens', 'interrupted', 'synthesized']

const PRIORITIES = ['low', 'medium', 'high', 'critical']

/**
 * Task kinds. `recurring` is a standing/routine job that is never "finished";
 * `oneoff` is a single delivery. The board filters by this.
 */
const KINDS = ['oneoff', 'recurring']

/** Task id prefix and counter, so ids read like Jira keys. */
const ID_PREFIX = 'KB'

export const inject = ['webServer', 'sessions']

/** Resolve the global board file. `DSH_HOME` is set by the Harness runtime. */
function boardFile() {
  const home = process.env.DSH_HOME
    ?? path.join(os.homedir(), '.dsh')
  return path.join(home, 'data', 'dsh-kanban', 'board.json')
}

function emptyBoard() {
  return { version: BOARD_VERSION, nextSeq: 1, tasks: [] }
}

/** Read the board, tolerating a missing or unreadable file. */
async function readBoard() {
  const file = boardFile()
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return emptyBoard()
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A corrupt file must not destroy the user's board silently: keep a copy.
    const backup = `${file}.corrupt-${Date.now()}`
    await fs.rename(file, backup).catch(() => {})
    return emptyBoard()
  }
  const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : []
  return {
    version: Number.isFinite(parsed.version) ? parsed.version : BOARD_VERSION,
    nextSeq: Number.isFinite(parsed.nextSeq) && parsed.nextSeq > 0
      ? parsed.nextSeq
      : tasks.length + 1,
    tasks: tasks
      .filter(task => task && typeof task.id === 'string')
      .map(task => ({
        ...task,
        // Boards written before per-session pause tracking have no map.
        pausedSessions: task.pausedSessions && typeof task.pausedSessions === 'object'
          ? task.pausedSessions
          : {},
        effort: normalizeEffort(task.effort),
      })),
  }
}

/**
 * Write the board atomically: a temp file in the same directory, then rename,
 * so an interrupted write cannot truncate the live document.
 */
let writeSeq = 0

/** Rename failures worth retrying: another process held the target open. */
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_ATTEMPTS = 6

/** Wait without holding a timer that keeps the process alive. */
function pause(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms).unref?.() })
}

async function writeBoard(board) {
  const file = boardFile()
  await fs.mkdir(path.dirname(file), { recursive: true })
  // Unique per call, not per millisecond: two writers in the same tick would
  // otherwise share a temp name, and the second rename would fail with ENOENT
  // after the first had already moved the file.
  const temp = `${file}.tmp-${process.pid}-${++writeSeq}-${Math.random().toString(36).slice(2, 8)}`
  await fs.writeFile(temp, JSON.stringify(board, null, 2), 'utf8')

  // Windows refuses to replace a file another process has open without
  // FILE_SHARE_DELETE. Antivirus and the search indexer do exactly that for a few
  // milliseconds right after a file is written, which is when this rename runs.
  // Seven orphaned `board.json.tmp-*` files proved it was happening repeatedly,
  // each one a write that succeeded and a rename that did not.
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(temp, file)
      return
    } catch (error) {
      const retryable = RENAME_RETRY_CODES.has(error?.code)
      if (!retryable || attempt >= RENAME_ATTEMPTS) {
        // Never leave an orphan behind: the caller may recover and carry on.
        await fs.rm(temp, { force: true }).catch(() => {})
        throw error
      }
      await pause(20 * attempt)
    }
  }
}

function nowIso() {
  return new Date().toISOString()
}

function newTaskId(board) {
  const seq = board.nextSeq
  board.nextSeq = seq + 1
  const suffix = Math.random().toString(36).slice(2, 6)
  return `${ID_PREFIX}-${seq}-${suffix}`
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function asStringArray(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') continue
    if (seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
  }
  return out
}

function normalizeStatus(value) {
  return STATUSES.includes(value) ? value : 'todo'
}

function normalizePriority(value) {
  return PRIORITIES.includes(value) ? value : 'medium'
}

/** Task kind; `oneoff` is the default for boards written before kinds existed. */
function normalizeKind(value) {
  return KINDS.includes(value) ? value : 'oneoff'
}

/** Pause cause, or null when the card is not paused. */
function normalizePauseReason(value) {
  return PAUSE_REASONS.includes(value) ? value : null
}

/**
 * Map one `turn/end` reason onto the column a linked card should occupy.
 *
 * Only a normally completed turn is a deliverable. Everything else — the user
 * aborting, an LLM failure, a truncated output, or a crash-orphaned turn that
 * `agent-loop` closed afterwards — leaves no result to review, so it parks the
 * card in `paused`. `forked` never reflects real work and is ignored, so the
 * caller leaves the card untouched.
 *
 * @param kind - `TurnEndReason['kind']` from the session event.
 * @returns `{ status, pauseReason }`, or undefined to leave the card alone.
 */
function statusForTurnEnd(kind) {
  if (kind === 'completed') return { status: 'review', pauseReason: null }
  if (kind === 'aborted') return { status: 'paused', pauseReason: 'aborted' }
  if (kind === 'error') return { status: 'paused', pauseReason: 'error' }
  if (kind === 'max-tokens') return { status: 'paused', pauseReason: 'max-tokens' }
  if (kind === 'interrupted') return { status: 'paused', pauseReason: 'interrupted' }
  // `forked`, or a reason added by a newer DSH: change nothing rather than
  // guessing a column.
  return undefined
}

/**
 * Statuses the automatic session-driven rules may overwrite.
 *
 * `done` and `archived` are the user's decisions: a finished card must not slip
 * back to `in_progress` just because the conversation is still alive, and an
 * archived card is out of play entirely.
 */
function isAutoMovable(status) {
  return status === 'todo' || status === 'in_progress' || status === 'review' || status === 'paused'
}

/**
 * Reject session ids already owned by another task.
 *
 * A session may belong to exactly one task: two cards claiming one conversation
 * would make the session-header chip ambiguous and let one task's archive action
 * retire another task's work. `excludeTaskId` lets an update re-submit its own
 * current ids without tripping the check.
 *
 * @param board - board to inspect.
 * @param sessionIds - candidate ids.
 * @param excludeTaskId - task allowed to hold these ids (the one being updated).
 * @returns the first conflicting session id, or undefined.
 */
function findSessionConflict(board, sessionIds, excludeTaskId) {
  if (sessionIds.length === 0) return undefined
  const wanted = new Set(sessionIds)
  for (const task of board.tasks) {
    if (task.id === excludeTaskId) continue
    // Archived tasks keep their history but no longer reserve the session: the
    // conversation can be picked up by a new card.
    if (task.status === 'archived') continue
    for (const id of task.sessionIds) {
      if (wanted.has(id)) return { sessionId: id, taskId: task.id, title: task.title }
    }
  }
  return undefined
}

/** Normalize a free-form tag list: trimmed, de-duplicated, length-capped. */
function normalizeTags(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const tag = entry.trim()
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag.slice(0, 32))
    if (out.length >= 12) break
  }
  return out
}

/** Pick the next order slot at the end of a column. */
function nextOrderIn(board, status) {
  let max = 0
  for (const task of board.tasks) {
    if (task.status !== status) continue
    if (typeof task.order === 'number' && task.order > max) max = task.order
  }
  return max + 1000
}

function findTask(board, id) {
  const task = board.tasks.find(candidate => candidate.id === id)
  if (!task) throw new Error(`Task not found: ${id}`)
  return task
}

/** Project a stored task into the shape the Client consumes. */
function publicTask(task) {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    kind: normalizeKind(task.kind),
    pauseReason: normalizePauseReason(task.pauseReason),
    pausedSessionIds: Object.keys(task.pausedSessions ?? {}),
    effort: normalizeEffort(task.effort),
    effortLabel: {
      ai: formatDuration(task.effort?.aiMs),
      human: formatDuration(task.effort?.humanMs),
    },
    tags: task.tags,
    sessionIds: task.sessionIds,
    order: task.order,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    // Archiving records when a task was retired; absent on live tasks.
    archivedAt: task.archivedAt ?? null,
  }
}

/**
 * Effort accounting: how long the agent worked and how long the human did.
 *
 * The two are measured differently on purpose, because only one of them is
 * observable.
 *
 *   AI time     is measured. A turn has a start and an end in the session log, so
 *               its duration is a fact. A single turn is capped so one runaway
 *               background job cannot put four hours on a card.
 *
 *   Human time  is inferred. There is no signal for "the person is thinking", so
 *               it is taken as the gap between a finished turn and the next real
 *               prompt, and each gap is capped: walking away for a day must not
 *               read as a day of work.
 *
 * A turn in flight does NOT count as human time. The agent is the one working; the
 * person may be watching, but counting both would inflate the total.
 *
 * Only events whose `source.kind` is `user` count as human input. Everything else
 * on that surface is synthetic context DSH injects for the model: runtime
 * snapshots, the skill catalog, the time context. A real session carries several
 * of these per prompt, so counting them all would multiply human effort.
 */

/**
 * Effort thresholds, overridable through the plugin row's `config`.
 *
 * Both caps exist because a duration is not an effort: a turn held open by a
 * background job is not agent attention, and an absence overnight is not work.
 */
const DEFAULT_AI_TURN_CAP_MINUTES = 30
const DEFAULT_HUMAN_GAP_CAP_MINUTES = 10

let AI_TURN_CAP_MS = DEFAULT_AI_TURN_CAP_MINUTES * 60 * 1000
let HUMAN_GAP_CAP_MS = DEFAULT_HUMAN_GAP_CAP_MINUTES * 60 * 1000

/**
 * Per-session clocks. Kept in memory and flushed to the board at turn boundaries,
 * so a busy session does not rewrite the file on every token.
 */
const effortClocks = new Map()

/** Unsaved deltas per session, applied to every task that links it. */
const pendingEffort = new Map()

function clockFor(sessionId) {
  let clock = effortClocks.get(sessionId)
  if (!clock) {
    clock = {
      /** When the current turn began, or null when no turn is in flight. */
      turnStartedAt: null,
      /** When the current human waiting window opened, or null. */
      idleSince: null,
      /**
       * Human milliseconds already credited during the current absence.
       *
       * The cap applies to the whole absence, not to each observation of it.
       * Incremental events during one absence used to reset the window each time,
       * so a single three-hour break could be credited ten minutes per event.
       */
      idleCreditedMs: 0,
      /** Total length of the absence so far, for diagnosing fragmentation. */
      idleElapsedMs: 0,
    }
    effortClocks.set(sessionId, clock)
  }
  return clock
}

/**
 * Credit whatever the current waiting window has accrued, without closing it.
 *
 * The cap applies to the whole absence, so the amount to add is the capped total
 * minus what was already credited for this window — not the capped slice on its
 * own, which would let one absence be credited several times over.
 *
 * @param clock - the session's clocks.
 * @param pending - the session's pending deltas.
 * @param at - the event time observing the window.
 * @returns the milliseconds newly credited.
 */
function bankHumanWindow(clock, pending, at) {
  if (clock.idleSince === null) return 0
  const elapsed = Math.max(0, at - clock.idleSince)
  const cappedTotal = Math.min(elapsed, HUMAN_GAP_CAP_MS)
  const credited = Math.max(0, cappedTotal - clock.idleCreditedMs)
  if (credited > 0) {
    pending.humanMs += credited
    clock.idleCreditedMs = cappedTotal
  }
  return credited
}

/**
 * Close the current waiting window, crediting the remainder.
 *
 * @param clock - the session's clocks.
 * @param pending - the session's pending deltas.
 * @param at - the event time closing the window.
 * @returns true when the absence ran past the cap, which reads as a break.
 */
function settleHumanWindow(clock, pending, at) {
  if (clock.idleSince === null) return false
  bankHumanWindow(clock, pending, at)
  const elapsed = Math.max(0, at - clock.idleSince)
  clock.idleSince = null
  clock.idleCreditedMs = 0
  clock.idleElapsedMs = 0
  return elapsed >= HUMAN_GAP_CAP_MS
}

/**
 * Open a fresh waiting window.
 *
 * @param clock - the session's clocks.
 * @param at - the event time opening the window.
 */
function openHumanWindow(clock, at) {
  clock.idleSince = at
  clock.idleCreditedMs = 0
  clock.idleElapsedMs = 0
}

function pendingFor(sessionId) {
  let pending = pendingEffort.get(sessionId)
  if (!pending) {
    pending = {
      aiMs: 0,
      humanMs: 0,
      turns: 0,
      userMessages: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      /** Absences long enough to count as a break rather than work. */
      breaks: 0,
    }
    pendingEffort.set(sessionId, pending)
  }
  return pending
}

/** True when this event carries a real human prompt rather than injected context. */
function isHumanPrompt(event) {
  return event?.type === 'user/message' && event?.data?.source?.kind === 'user'
}

/** Empty effort record for a task. */
function emptyEffort() {
  return {
    aiMs: 0,
    humanMs: 0,
    turns: 0,
    userMessages: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    breaks: 0,
    firstAt: null,
    lastAt: null,
  }
}

/** Normalize whatever is on disk into a complete effort record. */
function normalizeEffort(raw) {
  const base = emptyEffort()
  if (!raw || typeof raw !== 'object') return base
  for (const key of Object.keys(base)) {
    if (key === 'firstAt' || key === 'lastAt') {
      base[key] = typeof raw[key] === 'string' ? raw[key] : null
      continue
    }
    base[key] = Number.isFinite(raw[key]) && raw[key] >= 0 ? raw[key] : 0
  }
  return base
}

/**
 * Apply buffered deltas to every task that links the session, then clear them.
 *
 * @param sessionId - session whose pending effort should land on the board.
 */
async function flushEffort(sessionId) {
  const pending = pendingEffort.get(sessionId)
  if (!pending) return
  const hasWork = pending.aiMs > 0 || pending.humanMs > 0 || pending.turns > 0
    || pending.userMessages > 0 || pending.inputTokens > 0 || pending.outputTokens > 0
  if (!hasWork) return

  // Take a snapshot and clear first: a concurrent flush must not double count.
  const delta = { ...pending }
  for (const key of Object.keys(pending)) pending[key] = 0

  await withBoardLock(async (board) => {
    let dirty = false
    const stamp = nowIso()
    for (const task of board.tasks) {
      if (!Array.isArray(task.sessionIds) || !task.sessionIds.includes(sessionId)) continue
      // An archived card is retired; its sessions belong to history, not to this
      // month's totals.
      if (task.status === 'archived') continue
      const effort = normalizeEffort(task.effort)
      effort.aiMs += delta.aiMs
      effort.humanMs += delta.humanMs
      effort.turns += delta.turns
      effort.userMessages += delta.userMessages
      effort.inputTokens += delta.inputTokens
      effort.outputTokens += delta.outputTokens
      effort.cacheReadTokens += delta.cacheReadTokens
      effort.breaks += delta.breaks
      effort.firstAt = effort.firstAt ?? stamp
      effort.lastAt = stamp
      task.effort = effort
      dirty = true
    }
    return { dirty, value: dirty }
  })
}

/**
 * Pending idle timers, one per session.
 *
 * The last stretch of waiting has no event to close it: the person simply walks
 * away, and a purely event-driven model would never bank that time. Each window
 * therefore arms a timer for the cap, which flushes whatever accrued and releases
 * itself.
 */
const idleTimers = new Map()

/**
 * Arm the closing flush for the current waiting window.
 *
 * @param sessionId - session whose window is open.
 * @param clock - that session's clocks.
 * @param pending - that session's pending deltas.
 */
function scheduleIdleTimer(sessionId, clock, pending) {
  cancelIdleTimer(sessionId)
  const remaining = Math.max(0, HUMAN_GAP_CAP_MS - clock.idleCreditedMs)
  if (remaining <= 0) return
  const timer = setTimeout(() => {
    idleTimers.delete(sessionId)
    if (clock.idleSince === null) return
    // Close the window at the cap instant, which is what it is worth.
    const at = clock.idleSince + remaining
    settleHumanWindow(clock, pending, at)
    // The timer firing means the whole cap elapsed with no prompt, so this is a
    // break by definition — not an edge case to be decided by a comparison.
    pending.breaks += 1
    void flushEffort(sessionId)
  }, remaining + 50)
  // Never hold the process open for accounting.
  if (typeof timer.unref === 'function') timer.unref()
  idleTimers.set(sessionId, timer)
}

/** Drop a session's armed timer, if any. */
function cancelIdleTimer(sessionId) {
  const timer = idleTimers.get(sessionId)
  if (timer === undefined) return
  clearTimeout(timer)
  idleTimers.delete(sessionId)
}

/**
 * Fold one session event into the effort clocks.
 *
 * @param session - the session the event belongs to.
 * @param event - the committed session event.
 */
function trackEffort(session, event) {
  const sessionId = String(session?.id ?? '')
  if (sessionId === '') return
  const at = Number.isFinite(event?.time) ? event.time : Date.now()
  const clock = clockFor(sessionId)
  const pending = pendingFor(sessionId)

  if (event?.type === 'turn/start') {
    // A queued or steered prompt can start a turn with no fresh user message; any
    // open waiting window ends here either way.
    if (settleHumanWindow(clock, pending, at)) pending.breaks += 1
    clock.turnStartedAt = at
    pending.turns += 1
    cancelIdleTimer(sessionId)
    return
  }

  if (event?.type === 'turn/end') {
    if (clock.turnStartedAt !== null) {
      // Capped: a turn held open by a long background job is not 30+ minutes of
      // agent attention.
      pending.aiMs += Math.min(at - clock.turnStartedAt, AI_TURN_CAP_MS)
      clock.turnStartedAt = null
    }
    // The human now has a result to read; start their window.
    openHumanWindow(clock, at)
    scheduleIdleTimer(sessionId, clock, pending)
    void flushEffort(sessionId)
    return
  }

  if (isHumanPrompt(event)) {
    if (settleHumanWindow(clock, pending, at)) pending.breaks += 1
    pending.userMessages += 1
    // A prompt usually starts a turn immediately; if it does not, the person is
    // still the one at the keyboard, so a new window opens from here.
    openHumanWindow(clock, at)
    cancelIdleTimer(sessionId)
    void flushEffort(sessionId)
    return
  }

  if (event?.type === 'assistant/message' && event?.data?.usage) {
    const usage = event.data.usage
    if (Number.isFinite(usage.inputTokens)) pending.inputTokens += usage.inputTokens
    if (Number.isFinite(usage.outputTokens)) pending.outputTokens += usage.outputTokens
    if (Number.isFinite(usage.cacheReadTokens)) pending.cacheReadTokens += usage.cacheReadTokens
    void flushEffort(sessionId)
    return
  }

  // Any other event while the person waits advances their window without
  // resetting it, so a single absence is still credited once, up to the cap.
  if (clock.idleSince !== null && !runningSessions.has(sessionId)) {
    if (bankHumanWindow(clock, pending, at) > 0) void flushEffort(sessionId)
  }
}

/**
 * Human-readable duration in the compact form the board uses.
 *
 * @param ms - milliseconds.
 * @returns e.g. `0m`, `45m`, `2h 05m`.
 */
function formatDuration(ms) {
  const totalMinutes = Math.floor((Number.isFinite(ms) ? ms : 0) / 60000)
  if (totalMinutes < 60) return `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${hours}h ${String(minutes).padStart(2, '0')}m`
}

/**
 * Write serialization.
 *
 * Session events arrive from many turns at once, and a read-modify-write of
 * board.json from two listeners would drop one of the updates. Every mutation
 * that can run concurrently goes through this chain, which awaits the previous
 * link before reading.
 */
let writeChain = Promise.resolve()

/**
 * Run one mutation under the board lock.
 *
 * @param mutate - receives the freshly read board; return { dirty, value }.
 * @returns the mutator's value, after the write (when dirty) has landed.
 */
function withBoardLock(mutate) {
  const run = writeChain.then(async () => {
    const board = await readBoard()
    const { dirty, value } = await mutate(board)
    if (dirty) await writeBoard(board)
    return value
  })
  // Keep the chain alive after a failure so one bad mutation cannot stall it.
  writeChain = run.then(() => undefined, () => undefined)
  return run
}

/**
 * Host services captured at activation. The agent registry answers "is this
 * session mid-turn" for sessions that predate this plugin instance.
 */
let sessionServices = null

/**
 * Whether one session currently has a turn in flight.
 *
 * Two sources, in order:
 *   - the in-memory set filled by `turn/start` and emptied by `turn/end`;
 *   - the Host agent registry, which knows the truth even for a session that
 *     started before this plugin loaded.
 *
 * The registry matters after a reload: the set is then empty, and trusting it
 * alone would let a still-running sibling look idle, briefly dropping the card
 * into review. The set is kept as the first source because it is free and covers
 * the moment between `turn/start` and the agent registry catching up.
 *
 * @param sessionId - session to test.
 * @returns true while that session has an active turn.
 */
function isSessionRunning(sessionId) {
  if (runningSessions.has(sessionId)) return true
  try {
    const agents = sessionServices?.agents
    if (!agents || typeof agents.get !== 'function') return false
    return agents.get(sessionId)?.status === 'running'
  } catch {
    // A registry hiccup must not break the board update.
    return false
  }
}

/** Sessions with a turn currently in flight, maintained from session events. */
const runningSessions = new Set()

/**
 * Aggregate rule for a task linked to several sessions.
 *
 * Priority order, highest first:
 *   1. any linked session still in a turn  -> in_progress
 *   2. any linked session paused           -> paused (most recent cause wins)
 *   3. otherwise                           -> review
 *
 * Step 2 is what makes a failure visible. Under the previous "last event wins"
 * rule, a sibling that errored was silently overwritten by whichever session
 * finished last, so the board showed "awaiting review" for failed work.
 */
async function syncTasksForSession(sessionId, target) {
  await withBoardLock(async (board) => {
    let dirty = false
    for (const task of board.tasks) {
      if (!Array.isArray(task.sessionIds) || !task.sessionIds.includes(sessionId)) continue
      // The user's own decisions are never overwritten.
      if (!isAutoMovable(task.status)) continue

      // Record this session's own outcome before aggregating.
      const previousPaused = task.pausedSessions && typeof task.pausedSessions === 'object'
        ? task.pausedSessions
        : {}
      const paused = { ...previousPaused }
      if (target.status === 'paused' && target.pauseReason) {
        paused[sessionId] = { reason: target.pauseReason, at: nowIso() }
      } else {
        delete paused[sessionId]
      }
      // The bookkeeping itself must be persisted even when the visible status does
      // not change, otherwise a failure recorded while a sibling runs is lost.
      const bookkeepingChanged =
        Object.keys(paused).length !== Object.keys(previousPaused).length
        || Object.keys(paused).some(id => previousPaused[id]?.reason !== paused[id]?.reason)

      const anyRunning = task.sessionIds.some(id => isSessionRunning(id))
      const pauseEntries = Object.entries(paused)
      let next
      if (anyRunning) {
        next = { status: 'in_progress', pauseReason: null }
      } else if (pauseEntries.length > 0) {
        // Most recent cause wins, so the card explains the latest failure.
        pauseEntries.sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)))
        next = { status: 'paused', pauseReason: pauseEntries[0][1].reason }
      } else {
        next = { status: 'review', pauseReason: null }
      }

      // Keep the per-session memory so a later sibling event can still see it.
      task.pausedSessions = paused

      const sameStatus = task.status === next.status
      const sameReason = (task.pauseReason ?? null) === next.pauseReason
      if (sameStatus && sameReason) {
        // Nothing visible changed; persist only if the per-session record did.
        if (bookkeepingChanged) dirty = true
        continue
      }

      task.status = next.status
      task.pauseReason = next.pauseReason
      task.archivedAt = null
      task.updatedAt = nowIso()
      dirty = true
    }
    return { dirty, value: dirty }
  })
}

/**
 * Handle one committed session event.
 *
 * A turn start means work began; a turn end means it stopped, and its reason says
 * whether there is anything to review. Everything runs detached: the session
 * emitter is fire-and-forget and must never wait on board IO.
 *
 * @param session - the session the event belongs to.
 * @param event - the committed session event.
 */
function onSessionEvent(session, event) {
  const sessionId = String(session?.id ?? '')
  if (sessionId === '') return

  // Effort clocks run before the status rules: a turn end must finalize the AI
  // span and open the human window regardless of what the column does next.
  try {
    trackEffort(session, event)
  } catch (error) {
    // Accounting must never interfere with status syncing.
  }

  if (event?.type === 'turn/start') {
    runningSessions.add(sessionId)
    // `.catch` is load-bearing, not defensive habit. This promise used to be a
    // bare `void`: a writeBoard failure became an unhandled rejection that the
    // emitter's synchronous try/catch could not see, and it aborted app startup.
    // A lost column move is cosmetic; it must never be fatal.
    void syncTasksForSession(sessionId, { status: 'in_progress', pauseReason: null })
      .catch(() => { /* contained: see above */ })
    return
  }

  if (event?.type !== 'turn/end') return

  runningSessions.delete(sessionId)
  const mapped = statusForTurnEnd(event.data?.reason?.kind)
  // An unknown or fork-only reason changes nothing rather than guessing a column.
  if (!mapped) return
  void syncTasksForSession(sessionId, mapped)
    .catch(() => { /* contained: see above */ })
}

/**
 * Build one task from create arguments.
 * @param board - board under mutation, for id and order allocation.
 * @param args - caller arguments.
 */
function buildTask(board, args) {
  const title = asString(args.title).trim()
  if (title === '') throw new Error('A task needs a non-empty title')
  const status = normalizeStatus(args.status)
  const stamp = nowIso()
  return {
    id: newTaskId(board),
    title: title.slice(0, 200),
    description: asString(args.description).slice(0, 20000),
    status,
    priority: normalizePriority(args.priority),
    kind: normalizeKind(args.kind),
    pauseReason: status === 'paused' ? (normalizePauseReason(args.pauseReason) ?? 'synthesized') : null,
    tags: normalizeTags(args.tags),
    sessionIds: asStringArray(args.sessionIds),
    pausedSessions: {},
    effort: emptyEffort(),
    order: nextOrderIn(board, status),
    createdAt: stamp,
    updatedAt: stamp,
    archivedAt: status === 'archived' ? stamp : null,
  }
}

/** Apply a partial update, ignoring unknown fields and never trusting `id`. */
function applyPatch(task, patch) {
  if (typeof patch.title === 'string') {
    const title = patch.title.trim()
    if (title === '') throw new Error('A task needs a non-empty title')
    task.title = title.slice(0, 200)
  }
  if (typeof patch.description === 'string') task.description = patch.description.slice(0, 20000)
  if (patch.status !== undefined) task.status = normalizeStatus(patch.status)
  if (patch.priority !== undefined) task.priority = normalizePriority(patch.priority)
  if (patch.kind !== undefined) task.kind = normalizeKind(patch.kind)
  // Leaving `paused` clears the cause unless the patch names a new one.
  if (patch.pauseReason !== undefined) task.pauseReason = normalizePauseReason(patch.pauseReason)
  else if (patch.status !== undefined && task.status !== 'paused') task.pauseReason = null
  if (patch.tags !== undefined) task.tags = normalizeTags(patch.tags)
  if (patch.sessionIds !== undefined) task.sessionIds = asStringArray(patch.sessionIds)
  if (typeof patch.order === 'number' && Number.isFinite(patch.order)) task.order = patch.order
  task.updatedAt = nowIso()
  return task
}

/** RPC surface. Every method returns JSON-safe data or throws a message. */
const methods = {
  async 'board.load'() {
    const board = await readBoard()
    const tasks = [...board.tasks]
      .sort((a, b) => (a.order - b.order) || a.createdAt.localeCompare(b.createdAt))
      .map(publicTask)
    // `claimedSessionIds` lets the Client exclude sessions another card already
    // owns, so the link picker cannot create a duplicate claim.
    const claimedSessionIds = board.tasks
      .filter(task => task.status !== 'archived')
      .flatMap(task => task.sessionIds)
    // Board-wide totals for the header, so the client never re-adds numbers that
    // the Host already owns.
    const totals = emptyEffort()
    for (const task of tasks) {
      if (task.status === 'archived') continue
      const effort = task.effort
      for (const key of ['aiMs', 'humanMs', 'turns', 'userMessages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'breaks']) {
        totals[key] += effort?.[key] ?? 0
      }
    }
    return {
      tasks,
      statuses: STATUSES,
      priorities: PRIORITIES,
      kinds: KINDS,
      pauseReasons: PAUSE_REASONS,
      claimedSessionIds,
      effortCaps: {
        aiTurnMinutes: Math.round(AI_TURN_CAP_MS / 60000),
        humanGapMinutes: Math.round(HUMAN_GAP_CAP_MS / 60000),
      },
      totals: {
        ...totals,
        label: { ai: formatDuration(totals.aiMs), human: formatDuration(totals.humanMs) },
      },
    }
  },

  async 'task.create'(args) {
    return await withBoardLock(async (board) => {
      const task = buildTask(board, args)
      const conflict = findSessionConflict(board, task.sessionIds, task.id)
      if (conflict) {
        throw new Error(`Session ${conflict.sessionId} already belongs to task ${conflict.taskId} (${conflict.title})`)
      }
      board.tasks.push(task)
      return { dirty: true, value: publicTask(task) }
    })
  },

  async 'task.update'(args) {
    return await withBoardLock(async (board) => {
      const task = findTask(board, args.id)
      const patch = args.patch ?? {}
      if (patch.sessionIds !== undefined) {
        const conflict = findSessionConflict(board, asStringArray(patch.sessionIds), task.id)
        if (conflict) {
          throw new Error(`Session ${conflict.sessionId} already belongs to task ${conflict.taskId} (${conflict.title})`)
        }
      }
      applyPatch(task, patch)
      return { dirty: true, value: publicTask(task) }
    })
  },

  async 'task.move'(args) {
    return await withBoardLock(async (board) => {
      const task = findTask(board, args.id)
      const status = normalizeStatus(args.status)
      task.status = status
      // Dragging a card out of paused clears its cause; a manual move to paused
      // records that the user did it, not the session.
      task.pauseReason = status === 'paused'
        ? (normalizePauseReason(args.pauseReason) ?? 'synthesized')
        : null
      // A manual move is the user dismissing the automatic verdict, so the
      // remembered failures must go too; a later event derives them again.
      if (status !== 'paused') task.pausedSessions = {}
      task.order = typeof args.order === 'number' && Number.isFinite(args.order)
        ? args.order
        : nextOrderIn(board, status)
      task.updatedAt = nowIso()
      return { dirty: true, value: publicTask(task) }
    })
  },

  /**
   * Delete a task.
   *
   * Deleting removes only the card: it never archives or unlinks sessions on its
   * own. The caller may name a subset of the card's sessions to archive as part
   * of the same action, which the Client performs because only it owns
   * `ctx.workspaces`; `archiveSessionIds` echoes the ids to archive.
   */
  async 'task.delete'(args) {
    const board = await readBoard()
    const index = board.tasks.findIndex(task => task.id === args.id)
    if (index < 0) throw new Error(`Task not found: ${args.id}`)
    const task = board.tasks[index]
    // Only ids this card actually owns are eligible; anything else is ignored.
    const requested = asStringArray(args.archiveSessionIds)
    const archiveSessionIds = requested.length === 0
      ? []
      : task.sessionIds.filter(id => requested.includes(id))
    board.tasks.splice(index, 1)
    await writeBoard(board)
    return { deleted: args.id, archiveSessionIds }
  },

  /**
   * Archive a task: move it to the `archived` column and stamp `archivedAt`.
   *
   * The caller may name a subset of the card's sessions to archive alongside it;
   * with no list nothing is archived. Session archiving is the Client's job
   * because only the Client owns `ctx.workspaces`, so this returns the ids to act
   * on in `archiveSessionIds`.
   */
  async 'task.archive'(args) {
    const board = await readBoard()
    const task = findTask(board, args.id)
    const requested = asStringArray(args.archiveSessionIds)
    const archiveSessionIds = requested.length === 0
      ? []
      : task.sessionIds.filter(id => requested.includes(id))
    const stamp = nowIso()
    task.status = 'archived'
    task.archivedAt = stamp
    task.updatedAt = stamp
    await writeBoard(board)
    return { task: publicTask(task), sessionIds: [...task.sessionIds], archiveSessionIds }
  },

  /** Restore an archived task to a live column. */
  async 'task.unarchive'(args) {
    const board = await readBoard()
    const task = findTask(board, args.id)
    // Without an explicit target, restore to `done` (the last live column the
    // card could have occupied) instead of falling back to `todo`.
    const requested = args.status === undefined ? 'done' : normalizeStatus(args.status)
    task.status = requested === 'archived' ? 'done' : requested
    task.archivedAt = null
    task.updatedAt = nowIso()
    task.order = nextOrderIn(board, task.status)
    await writeBoard(board)
    return publicTask(task)
  },

  /** Link one session to a task. Idempotent. Rejects a session another task owns. */
  async 'task.linkSession'(args) {
    const board = await readBoard()
    const task = findTask(board, args.id)
    const sessionId = asString(args.sessionId).trim()
    if (sessionId === '') throw new Error('A session id is required')
    if (!task.sessionIds.includes(sessionId)) {
      const conflict = findSessionConflict(board, [sessionId], task.id)
      if (conflict) {
        throw new Error(`Session ${conflict.sessionId} already belongs to task ${conflict.taskId} (${conflict.title})`)
      }
      task.sessionIds.push(sessionId)
      task.updatedAt = nowIso()
      await writeBoard(board)
    }
    return publicTask(task)
  },

  /** Unlink one session. Idempotent. */
  async 'task.unlinkSession'(args) {
    const board = await readBoard()
    const task = findTask(board, args.id)
    const before = task.sessionIds.length
    task.sessionIds = task.sessionIds.filter(id => id !== args.sessionId)
    if (task.sessionIds.length !== before) {
      task.updatedAt = nowIso()
      await writeBoard(board)
    }
    return publicTask(task)
  },

  /** Session → task direction: every task that lists this session. */
  async 'session.tasks'(args) {
    const board = await readBoard()
    const sessionId = asString(args.sessionId)
    if (sessionId === '') return { tasks: [] }
    return {
      tasks: board.tasks
        .filter(task => task.sessionIds.includes(sessionId))
        .map(publicTask),
    }
  },
}

async function handleRpc(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, error: 'Use POST' }))
    return
  }
  // Collect Buffers, then decode once: decoding each chunk separately can split
  // a multi-byte UTF-8 character across a chunk boundary and corrupt CJK text.
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > 4 * 1024 * 1024) throw new Error('Request body too large')
      chunks.push(buf)
    }
    const body = Buffer.concat(chunks).toString('utf8')
    const payload = body === '' ? {} : JSON.parse(body)
    const method = payload.method
    const handler = methods[method]
    if (typeof handler !== 'function') throw new Error(`Unknown method: ${String(method)}`)
    const data = await handler(payload.args ?? {})
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, data }))
  } catch (error) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
  }
}

/** Tool definitions, so the agent can drive the board without the UI. */
function toolDefinitions() {
  const call = async (method, args) => methods[method](args)
  return [
    {
      name: 'kanban_list',
      description: 'List every kanban task with its status, priority and linked session ids.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        const { tasks } = await call('board.load', {})
        return { tasks }
      },
    },
    {
      name: 'kanban_create',
      description: 'Create a kanban task. Optionally link existing session ids.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Task title.' },
          description: { type: 'string', description: 'Optional details.' },
          status: { type: 'string', enum: STATUSES },
          priority: { type: 'string', enum: PRIORITIES },
          kind: {
            type: 'string',
            enum: KINDS,
            description: 'oneoff for a single delivery, recurring for a standing routine task.',
          },
          tags: { type: 'array', items: { type: 'string' } },
          sessionIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Session ids to associate with this task. A session may belong to only one task.',
          },
        },
        required: ['title'],
        additionalProperties: false,
      },
      async execute(args) { return await call('task.create', args) },
    },
    {
      name: 'kanban_update',
      description: 'Update a kanban task: title, description, status, priority, tags or linked sessions.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id, such as KB-1-abcd.' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: STATUSES },
          priority: { type: 'string', enum: PRIORITIES },
          kind: { type: 'string', enum: KINDS },
          tags: { type: 'array', items: { type: 'string' } },
          sessionIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args) {
        const { id, ...patch } = args
        return await call('task.update', { id, patch })
      },
    },
    {
      name: 'kanban_archive',
      description: 'Archive a task (move it to the archived column), or restore it. '
        + 'Archiving never deletes. Name archiveSessionIds to also archive a subset of its sessions.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id.' },
          restore: { type: 'boolean', description: 'True restores an archived task to done.' },
          archiveSessionIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Subset of the task\'s linked sessions to archive too. Omit to archive none.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args) {
        if (args.restore === true) return await call('task.unarchive', { id: args.id })
        const result = await call('task.archive', {
          id: args.id,
          archiveSessionIds: args.archiveSessionIds ?? [],
        })
        return {
          task: result.task,
          linkedSessionIds: result.sessionIds,
          archiveSessionIds: result.archiveSessionIds,
        }
      },
    },
    {
      name: 'kanban_delete',
      description: 'Delete a task card. Sessions are NOT archived unless named in archiveSessionIds.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id.' },
          archiveSessionIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Subset of the task\'s linked sessions to archive as well. Omit to archive none.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args) {
        return await call('task.delete', {
          id: args.id,
          archiveSessionIds: args.archiveSessionIds ?? [],
        })
      },
    },
    {
      name: 'kanban_link_session',
      description: 'Associate a session with a kanban task, or remove the association.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id.' },
          sessionId: { type: 'string', description: 'Session id to link or unlink.' },
          linked: { type: 'boolean', description: 'False removes the link; default true.' },
        },
        required: ['id', 'sessionId'],
        additionalProperties: false,
      },
      async execute(args) {
        const method = args.linked === false ? 'task.unlinkSession' : 'task.linkSession'
        return await call(method, args)
      },
    },
  ]
}

/**
 * Install the RPC route and the agent tools.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx, config = {}) {
  // Effort thresholds, in minutes. Invalid or missing values keep the defaults,
  // so an older board config cannot silently disable the caps.
  const aiCap = Number(config.aiTurnCapMinutes)
  const humanCap = Number(config.humanGapCapMinutes)
  AI_TURN_CAP_MS = (Number.isFinite(aiCap) && aiCap > 0 ? aiCap : DEFAULT_AI_TURN_CAP_MINUTES) * 60 * 1000
  HUMAN_GAP_CAP_MS = (Number.isFinite(humanCap) && humanCap > 0 ? humanCap : DEFAULT_HUMAN_GAP_CAP_MINUTES) * 60 * 1000

  const webServer = ctx.get('webServer') ?? ctx.get('httpServer')
  if (!webServer) {
    throw new Error('dsh-kanban: no webServer service; the RPC route cannot be registered')
  }

  sessionServices = {
    agents: ctx.get('agents'),
  }

  ctx.effect(
    () => webServer.register({ kind: 'exact', path: ROUTE, handler: handleRpc }),
    'dsh-kanban: rpc route',
  )

  // Session-driven status sync: a turn start moves linked cards to in progress,
  // and its end moves them to review (completed) or paused (anything else).
  // `session/event` is a Host-wide broadcast, so one listener covers every
  // session, past and future. Containment here keeps a failure from reaching the
  // conversation — but it has to cover both failure shapes: a synchronous throw
  // AND a rejected promise. Catching only the former is what let a rename error
  // escape and abort app startup.
  ctx.effect(
    () => ctx.on('session/event', (session, event) => {
      try {
        const result = onSessionEvent(session, event)
        if (result && typeof result.then === 'function') {
          void result.catch(error => {
            ctx.logger?.warn?.(`dsh-kanban: session sync failed: ${String(error)}`)
          })
        }
      } catch (error) {
        ctx.logger?.warn?.(`dsh-kanban: session sync failed: ${String(error)}`)
      }
    }),
    'dsh-kanban: session status sync',
  )

  // Tools are optional: a profile without the tools service still gets the UI.
  ctx.inject(['tools'], (toolCtx) => {
    for (const definition of toolDefinitions()) {
      toolCtx.effect(
        () => toolCtx.tools.register(definition),
        `dsh-kanban: tool ${definition.name}`,
      )
    }
  })
}
