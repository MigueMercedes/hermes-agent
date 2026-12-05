import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AgentsView } from '@/app/agents'
import { registry } from '@/contrib/registry'
import { en } from '@/i18n/en'
import { $kanbanWorkers, KANBAN_WORKERS_AREA, type KanbanWorkersSource } from '@/store/kanban-workers'
import { $subagentsBySession, type SubagentProgress } from '@/store/subagents'

import { useStatusbarItems } from './use-statusbar-items'

const copy = en.shell.statusbar

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>

function subagent(id: string, status: SubagentProgress['status']): SubagentProgress {
  return {
    filesRead: [],
    filesWritten: [],
    goal: `goal ${id}`,
    id,
    parentId: null,
    startedAt: Date.now(),
    status,
    stream: [],
    taskCount: 1,
    taskIndex: 0,
    updatedAt: Date.now()
  }
}

function kanbanSource(workers: number) {
  return {
    active: async () =>
      Array.from({ length: workers }, (_, i) => ({
        run_id: i,
        started_at: Math.floor(Date.now() / 1000) - 65,
        task_assignee: 'coder',
        task_id: `t_${i}`,
        task_title: `Fix bug ${i}`
      })),
    boards: async () => [{ name: 'Main board', running: workers, slug: 'main' }],
    open: vi.fn<KanbanWorkersSource['open']>()
  } satisfies KanbanWorkersSource
}

let disposers: Array<() => void> = []

function agentsItem() {
  const hook = renderHook(
    () =>
      useStatusbarItems({
        agentsOpen: false,
        changeSessionCwd: async () => {},
        chatOpen: true,
        commandCenterOpen: false,
        extraLeftItems: [],
        extraRightItems: [],
        freshDraftReady: false,
        gatewayState: 'open',
        inferenceStatus: null,
        openAgents: () => {},
        openCommandCenterSection: () => {},
        requestGateway: async () => undefined as never,
        statusSnapshot: null,
        toggleCommandCenter: () => {}
      }),
    { wrapper }
  )

  return () => hook.result.current.leftStatusbarItems.find(item => item.id === 'agents')!
}

// The poller's first tick is a chain of resolved promises; let it land.
const settle = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

afterEach(async () => {
  cleanup()
  disposers.forEach(dispose => dispose())
  disposers = []
  $subagentsBySession.set({})
  $kanbanWorkers.set([])
})

describe('statusbar Agents button with kanban workers', () => {
  it('behaves exactly as before when no kanban source is registered', async () => {
    $subagentsBySession.set({ s1: [subagent('a', 'running'), subagent('b', 'running')] })
    const item = agentsItem()
    await settle()

    expect(item().detail).toBe(copy.subagents(2))
    expect(item().title).toBe(copy.openAgents)
  })

  it('counts subagents plus running kanban workers and breaks the total down in the title', async () => {
    disposers.push(registry.register({ area: KANBAN_WORKERS_AREA, data: kanbanSource(3), id: 'kanban:workers' }))
    $subagentsBySession.set({ s1: [subagent('a', 'running'), subagent('b', 'running')] })
    const item = agentsItem()
    await settle()

    expect(item().detail).toBe(en.agents.runningCount(5))
    expect(item().title).toBe(`${copy.openAgents} · ${copy.subagents(2)} · ${en.agents.kanbanWorkersCount(3)}`)
  })

  it('shows kanban workers alone as running', async () => {
    disposers.push(registry.register({ area: KANBAN_WORKERS_AREA, data: kanbanSource(1), id: 'kanban:workers' }))
    const item = agentsItem()
    await settle()

    expect(item().detail).toBe(en.agents.runningCount(1))
  })
})

describe('Agents panel kanban workers section', () => {
  it('lists running workers and opens the card on its board', async () => {
    const source = kanbanSource(2)

    disposers.push(registry.register({ area: KANBAN_WORKERS_AREA, data: source, id: 'kanban:workers' }))
    render(<AgentsView onClose={() => {}} />, { wrapper })
    await settle()

    expect(screen.getByText(en.agents.kanbanTitle)).toBeTruthy()
    expect(screen.getByText('Fix bug 1')).toBeTruthy()
    expect(screen.getAllByText(/Main board · t_0 · coder/)).toHaveLength(1)
    // Live elapsed since the run's started_at (65s ago, floored to the second).
    const row = screen.getByRole('button', { name: `${en.agents.kanbanOpen}: Fix bug 1` })

    expect(row.textContent).toMatch(/1:0[56]$/)

    act(() => row.click())
    expect(source.open).toHaveBeenCalledWith('main', 't_1')
  })
})
