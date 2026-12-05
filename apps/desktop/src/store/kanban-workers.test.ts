import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registry } from '@/contrib/registry'

import {
  $kanbanWorkers,
  KANBAN_WORKERS_AREA,
  KANBAN_WORKERS_MAX_BACKOFF_MS,
  KANBAN_WORKERS_POLL_MS,
  type KanbanWorkerRun,
  type KanbanWorkersBoard,
  type KanbanWorkersSource,
  openKanbanWorker,
  startKanbanWorkersPoller
} from './kanban-workers'
import { $connection } from './session'

const run = (taskId: string, extra: Partial<KanbanWorkerRun> = {}): KanbanWorkerRun => ({
  profile: 'coder',
  run_id: `r-${taskId}`,
  started_at: 1_700_000_000,
  task_assignee: 'coder',
  task_id: taskId,
  task_title: `Title ${taskId}`,
  ...extra
})

function fakeSource(boards: KanbanWorkersBoard[], runs: Record<string, KanbanWorkerRun[]>) {
  return {
    active: vi.fn(async (board: string) => runs[board] ?? []),
    boards: vi.fn(async () => boards),
    open: vi.fn()
  } satisfies KanbanWorkersSource
}

let disposers: Array<() => void> = []

function register(source: KanbanWorkersSource) {
  disposers.push(registry.register({ area: KANBAN_WORKERS_AREA, data: source, id: 'kanban:workers' }))
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}

// `.value`, not `.get()`: reading an unmounted store with `get()` mounts it,
// which would start the store's own poller next to the one under test.
const published = () => $kanbanWorkers.value ?? []

// Let pending promise chains (boards → active → publish) settle.
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  setHidden(false)
})

afterEach(() => {
  disposers.forEach(dispose => dispose())
  disposers = []
  $kanbanWorkers.set([])
  $connection.set(null)
  vi.useRealTimers()
})

describe('kanban workers poller', () => {
  it('reads /workers/active only for boards with running cards, and maps rows', async () => {
    const source = fakeSource(
      [
        { name: 'Main board', running: 2, slug: 'main' },
        { name: 'Idle', running: 0, slug: 'idle' }
      ],
      { main: [run('t_1'), run('t_2', { task_assignee: null })] }
    )

    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()

    expect(source.boards).toHaveBeenCalledTimes(1)
    expect(source.active.mock.calls).toEqual([['main']])
    expect(published()).toEqual([
      expect.objectContaining({
        assignee: 'coder',
        board: 'main',
        boardName: 'Main board',
        startedAtMs: 1_700_000_000_000,
        taskId: 't_1',
        title: 'Title t_1'
      }),
      expect.objectContaining({ assignee: null, profile: 'coder', taskId: 't_2' })
    ])
  })

  it('polls once per interval and skips /workers/active when nothing runs', async () => {
    const source = fakeSource([{ name: 'Main', running: 0, slug: 'main' }], {})

    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS - 1)
    expect(source.boards).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(source.boards).toHaveBeenCalledTimes(2)
    expect(source.active).not.toHaveBeenCalled()
  })

  it('pauses while the document is hidden and polls at once on return', async () => {
    const source = fakeSource([{ running: 1, slug: 'main' }], { main: [run('t_1')] })

    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS * 4)
    expect(source.boards).toHaveBeenCalledTimes(1)

    setHidden(false)
    await flush()
    expect(source.boards).toHaveBeenCalledTimes(2)
  })

  it('backs off silently on errors and clears the rows', async () => {
    const source = fakeSource([{ running: 1, slug: 'main' }], { main: [run('t_1')] })

    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()
    expect(published()).toHaveLength(1)

    source.boards.mockRejectedValue(new Error('kanban api not ready'))
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS)
    expect(source.boards).toHaveBeenCalledTimes(2)
    expect(published()).toEqual([])

    // First failure doubles the wait; the next poll is not at the base interval.
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS)
    expect(source.boards).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS)
    expect(source.boards).toHaveBeenCalledTimes(3)

    // Capped.
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_MAX_BACKOFF_MS * 3)
    const calls = source.boards.mock.calls.length
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_MAX_BACKOFF_MS)
    expect(source.boards.mock.calls.length).toBe(calls + 1)
  })

  it('drops one failing board without losing the others', async () => {
    const source = fakeSource(
      [
        { running: 1, slug: 'a' },
        { running: 1, slug: 'b' }
      ],
      { b: [run('t_b')] }
    )

    source.active.mockImplementation(async board => {
      if (board === 'a') {
        throw new Error('404')
      }

      return [run('t_b')]
    })
    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()

    expect(published().map(worker => worker.taskId)).toEqual(['t_b'])
  })

  it('shows nothing without a source and starts as soon as one registers', async () => {
    $kanbanWorkers.set([
      { assignee: null, board: 'x', boardName: 'x', key: 'x', profile: null, startedAtMs: null, taskId: 'x', title: 'x' }
    ])
    disposers.push(startKanbanWorkersPoller())
    await flush()
    expect(published()).toEqual([])
    expect(openKanbanWorker({ board: 'main', taskId: 't_1' })).toBe(false)

    const source = fakeSource([{ running: 1, slug: 'main' }], { main: [run('t_1')] })

    register(source)
    await flush()
    expect(published()).toHaveLength(1)

    expect(openKanbanWorker({ board: 'main', taskId: 't_1' })).toBe(true)
    expect(source.open).toHaveBeenCalledWith('main', 't_1')
  })

  it('clears and re-polls when the connection changes', async () => {
    const source = fakeSource([{ running: 1, slug: 'main' }], { main: [run('t_1')] })

    register(source)
    disposers.push(startKanbanWorkersPoller())
    await flush()
    source.boards.mockReturnValue(new Promise(() => undefined))

    $connection.set({ connectionId: 'remote-1', mode: 'remote' } as never)
    expect(published()).toEqual([])
    await flush()
    expect(source.boards).toHaveBeenCalledTimes(2)
  })

  it('stops polling when stopped', async () => {
    const source = fakeSource([{ running: 1, slug: 'main' }], { main: [run('t_1')] })

    register(source)
    const stop = startKanbanWorkersPoller()
    await flush()
    stop()
    await vi.advanceTimersByTimeAsync(KANBAN_WORKERS_POLL_MS * 3)
    expect(source.boards).toHaveBeenCalledTimes(1)
  })
})
