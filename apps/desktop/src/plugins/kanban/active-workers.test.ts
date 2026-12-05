import type * as Sdk from '@hermes/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { kanbanWorkersSource } from './active-workers'
import * as api from './api'
import { $openTaskRequest } from './ui'

const navigate = vi.hoisted(() => vi.fn())

vi.mock('@hermes/plugin-sdk', async importOriginal => {
  const sdk = await importOriginal<typeof Sdk>()

  return { ...sdk, host: { ...sdk.host, navigate } }
})

vi.mock('./api', async importOriginal => ({
  ...(await importOriginal<typeof api>()),
  fetchActiveWorkers: vi.fn(),
  fetchBoards: vi.fn()
}))

afterEach(() => {
  api.$boardSlug.set('')
  $openTaskRequest.set(null)
  navigate.mockReset()
})

describe('kanban workers source', () => {
  it('reports each board with its running count (0 when absent)', async () => {
    vi.mocked(api.fetchBoards).mockResolvedValue({
      boards: [
        { counts: { ready: 1, running: 2 }, name: 'Main', slug: 'main' },
        { slug: 'empty' }
      ],
      current: 'main'
    })

    expect(await kanbanWorkersSource.boards()).toEqual([
      { name: 'Main', running: 2, slug: 'main' },
      { name: undefined, running: 0, slug: 'empty' }
    ])
  })

  it('opens the card: switches board, parks the task for the page, navigates', () => {
    kanbanWorkersSource.open('ops', 't_42')

    expect(api.$boardSlug.get()).toBe('ops')
    expect($openTaskRequest.get()).toBe('t_42')
    expect(navigate).toHaveBeenCalledWith('/kanban')
  })
})
