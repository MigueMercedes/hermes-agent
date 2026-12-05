import { atom, computed, onMount } from 'nanostores'

import { registry } from '@/contrib/registry'

import { $connection } from './session'

/**
 * Running kanban workers across every board, for the status-bar Agents button
 * and the Agents panel.
 *
 *   data kind (`data`):  kanban.workers  (KanbanWorkersSource)
 *
 * Core never imports the kanban plugin: the plugin registers a source (its own
 * REST door) in this area while it is enabled. No source — plugin off, or
 * unloaded — means no rows, so the Agents button behaves exactly as before.
 *
 * One shared poller, started by the first subscriber and stopped with the
 * last (nanostores `onMount`): one `boards()` call per tick, then `active()`
 * only for boards reporting running cards. It sleeps while the document is
 * hidden, backs off on errors and never surfaces them — a backend that is not
 * ready, or a remote one without the kanban plugin, just shows nothing.
 */
export const KANBAN_WORKERS_AREA = 'kanban.workers'

/** One board as `boards()` reports it: identity plus its running-card count. */
export interface KanbanWorkersBoard {
  name?: null | string
  running: number
  slug: string
}

/** One open run, as the kanban `/workers/active` endpoint returns it. */
export interface KanbanWorkerRun {
  profile?: null | string
  run_id: number | string
  /** Unix seconds. */
  started_at?: null | number
  task_assignee?: null | string
  task_id: string
  task_title?: null | string
}

/** Payload of the `kanban.workers` data contribution. */
export interface KanbanWorkersSource {
  active: (board: string) => Promise<readonly KanbanWorkerRun[]>
  boards: () => Promise<readonly KanbanWorkersBoard[]>
  /** Open the card on its board (navigates to the Kanban page). */
  open: (board: string, taskId: string) => void
}

export interface KanbanWorker {
  assignee: null | string
  board: string
  boardName: string
  /** Stable row key: board + run id. */
  key: string
  profile: null | string
  /** Epoch milliseconds, or null when the run reported no start. */
  startedAtMs: null | number
  taskId: string
  title: string
}

export const KANBAN_WORKERS_POLL_MS = 15_000
export const KANBAN_WORKERS_MAX_BACKOFF_MS = 120_000

const EMPTY: readonly KanbanWorker[] = Object.freeze([])

export const $kanbanWorkers = atom<readonly KanbanWorker[]>(EMPTY)

export const $kanbanWorkersRunning = computed($kanbanWorkers, workers => workers.length)

function kanbanWorkersSource(): KanbanWorkersSource | null {
  for (const contribution of registry.getArea(KANBAN_WORKERS_AREA)) {
    const data = contribution.data as Partial<KanbanWorkersSource> | undefined

    if (
      typeof data?.boards === 'function' &&
      typeof data.active === 'function' &&
      typeof data.open === 'function'
    ) {
      return data as KanbanWorkersSource
    }
  }

  return null
}

/** Open a worker's card through the registered source; false when none is. */
export function openKanbanWorker(worker: Pick<KanbanWorker, 'board' | 'taskId'>): boolean {
  const source = kanbanWorkersSource()

  if (!source) {
    return false
  }

  source.open(worker.board, worker.taskId)

  return true
}

const text = (value: unknown): null | string => (typeof value === 'string' && value.trim() ? value.trim() : null)

function toWorker(board: KanbanWorkersBoard, run: KanbanWorkerRun): KanbanWorker | null {
  const taskId = text(run?.task_id)

  if (!taskId) {
    return null
  }

  return {
    assignee: text(run.task_assignee),
    board: board.slug,
    boardName: text(board.name) ?? board.slug,
    key: `${board.slug}\0${String(run.run_id ?? taskId)}`,
    profile: text(run.profile),
    startedAtMs: typeof run.started_at === 'number' && run.started_at > 0 ? run.started_at * 1000 : null,
    taskId,
    title: text(run.task_title) ?? taskId
  }
}

/** One poll: boards first, then open runs only where something is running. */
export async function fetchKanbanWorkers(source: KanbanWorkersSource): Promise<readonly KanbanWorker[]> {
  const boards = (await source.boards()).filter(board => board?.slug && board.running > 0)

  const perBoard = await Promise.allSettled(
    boards.map(async board => (await source.active(board.slug)).map(run => toWorker(board, run)))
  )

  const workers = perBoard.flatMap(result => (result.status === 'fulfilled' ? result.value : []))

  return workers.filter((worker): worker is KanbanWorker => worker !== null)
}

const sameWorkers = (a: readonly KanbanWorker[], b: readonly KanbanWorker[]) =>
  a.length === b.length &&
  a.every((worker, i) => {
    const other = b[i]!

    return (
      worker.key === other.key &&
      worker.title === other.title &&
      worker.boardName === other.boardName &&
      worker.assignee === other.assignee &&
      worker.profile === other.profile &&
      worker.startedAtMs === other.startedAtMs
    )
  })

function publish(next: readonly KanbanWorker[]): void {
  const value = next.length === 0 ? EMPTY : next

  // Keep the reference on a no-op so subscribers (the status bar) don't re-render.
  // `.value`, not `.get()`: `get()` on an unmounted store mounts it, which
  // would start a second poller from inside this one.
  if (!sameWorkers($kanbanWorkers.value ?? EMPTY, value)) {
    $kanbanWorkers.set(value)
  }
}

const connectionKey = computed($connection, connection => connection?.connectionId ?? connection?.mode ?? null)

const documentHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

/** Start the shared poller. Returns its stopper. Exported for tests; the app
 *  starts it through `$kanbanWorkers`'s mount. */
export function startKanbanWorkersPoller(): () => void {
  let timer: null | ReturnType<typeof setTimeout> = null
  let failures = 0
  // Bumped on every restart (source/connection change, stop): a poll that
  // started before it can never publish over newer state.
  let generation = 0
  let stopped = false

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const schedule = (ms: number) => {
    clearTimer()
    timer = setTimeout(() => void tick(), ms)
  }

  const tick = async () => {
    clearTimer()

    if (stopped || documentHidden()) {
      return // visibilitychange restarts the loop
    }

    const source = kanbanWorkersSource()

    if (!source) {
      publish(EMPTY)

      return // the registry listener restarts the loop when a source arrives
    }

    const current = ++generation

    try {
      const workers = await fetchKanbanWorkers(source)

      if (current !== generation || stopped) {
        return
      }

      failures = 0
      publish(workers)
      schedule(KANBAN_WORKERS_POLL_MS)
    } catch {
      if (current !== generation || stopped) {
        return
      }

      failures += 1
      publish(EMPTY)
      schedule(Math.min(KANBAN_WORKERS_POLL_MS * 2 ** failures, KANBAN_WORKERS_MAX_BACKOFF_MS))
    }
  }

  const restart = () => {
    generation += 1
    failures = 0
    void tick()
  }

  const onVisibility = () => {
    if (documentHidden()) {
      generation += 1
      clearTimer()
    } else {
      void tick()
    }
  }

  const unsubs = [
    registry.subscribeArea(KANBAN_WORKERS_AREA, restart),
    connectionKey.listen(() => {
      // Another gateway's boards: never paint the previous one's rows.
      publish(EMPTY)
      restart()
    })
  ]

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }

  void tick()

  return () => {
    stopped = true
    generation += 1
    clearTimer()
    unsubs.forEach(unsub => unsub())

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}

onMount($kanbanWorkers, () => startKanbanWorkersPoller())
