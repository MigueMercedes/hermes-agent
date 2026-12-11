import type { GatewayEvent } from '@hermes/shared'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AGENT_PREVIEW_POPOUT_KEY } from '@/store/agent-preview-popout'
import { $rightRailActiveTabId } from '@/store/layout'
import {
  $browserPages,
  $poppedBrowserTabIds,
  $previewTabs,
  closeRightRail,
  markBrowserTabPopped,
  type PreviewTarget
} from '@/store/preview'
import { $activeSessionId, $currentCwd, $messages, $selectedStoredSessionId } from '@/store/session'

import { usePreviewRouting } from './use-preview-routing'

// «Open agent previews in a separate window»: an agent's desktop_preview open
// of a web page pops out into its own Browser window (reusing one that is
// already out) instead of squeezing into the side pane.

const RUNTIME_SESSION_ID = '20261209_040000_abcdef'

function urlTarget(url: string): PreviewTarget {
  return { kind: 'url', label: url, source: url, url }
}

function fileTarget(path: string): PreviewTarget {
  return { kind: 'file', label: path, path, previewKind: 'html', source: path, url: `file://${path}` }
}

let handleEvent: (event: GatewayEvent) => void = () => undefined

function Harness() {
  const routing = usePreviewRouting({ baseHandleGatewayEvent: vi.fn(), currentCwd: '/work', requestGateway: vi.fn() })

  useEffect(() => {
    handleEvent = routing.handleDesktopGatewayEvent
  }, [routing.handleDesktopGatewayEvent])

  return null
}

async function emitOpen(url: string, sessionId = RUNTIME_SESSION_ID) {
  await act(async () => {
    handleEvent({ payload: { url }, session_id: sessionId, type: 'preview.open' } as unknown as GatewayEvent)
  })
}

// One relay for the whole file: the bridge caches the bus it first finds.
const relaySend = vi.fn()
const relay = { onMessage: vi.fn(() => () => undefined), send: relaySend }
const openBrowserWindow = vi.fn(async () => ({ ok: true }))

function installBridge({ popOut = true }: { popOut?: boolean } = {}) {
  Object.defineProperty(window, 'hermesDesktop', {
    configurable: true,
    value: {
      normalizePreviewTarget: vi.fn(async (target: string) =>
        target.startsWith('http') ? urlTarget(target) : fileTarget(target)
      ),
      ...(popOut ? { openBrowserWindow } : {}),
      windowRelay: relay
    }
  })
}

const navigates = () => relaySend.mock.calls.map(([message]) => message).filter(m => m?.kind === 'navigate')

describe('agent previews in a separate window', () => {
  beforeEach(() => {
    $activeSessionId.set(RUNTIME_SESSION_ID)
    $currentCwd.set('/work')
    $messages.set([])
    $browserPages.set({})
    closeRightRail()
    window.localStorage.clear()
    window.localStorage.setItem(AGENT_PREVIEW_POPOUT_KEY, 'true')
    relaySend.mockClear()
    openBrowserWindow.mockClear()
    installBridge()
  })

  afterEach(() => {
    cleanup()
    for (const id of $poppedBrowserTabIds.get()) {
      markBrowserTabPopped(id, false)
    }
    closeRightRail()
    $activeSessionId.set(null)
    $selectedStoredSessionId.set(null)
    window.localStorage.clear()
  })

  it('ON with no window: opens the page and pops it out at once', async () => {
    render(<Harness />)

    await emitOpen('http://127.0.0.1:8797/a/one')

    await waitFor(() => expect(openBrowserWindow).toHaveBeenCalledTimes(1))
    const [tab] = $previewTabs.get()
    expect(tab.target.url).toBe('http://127.0.0.1:8797/a/one')
    expect(openBrowserWindow).toHaveBeenCalledWith(tab.id)
    expect($poppedBrowserTabIds.get().has(tab.id)).toBe(true)
    // Not fronted in the side panel: the window is where it shows.
    expect($rightRailActiveTabId.get()).not.toBe(tab.id)
  })

  it('ON with a window already out: navigates and focuses that window, no second window', async () => {
    render(<Harness />)

    await emitOpen('http://127.0.0.1:8797/a/one')
    await waitFor(() => expect(openBrowserWindow).toHaveBeenCalledTimes(1))
    const [tab] = $previewTabs.get()

    await emitOpen('http://127.0.0.1:8797/a/two')

    await waitFor(() =>
      expect(navigates()).toEqual([
        { kind: 'navigate', label: 'http://127.0.0.1:8797/a/two', tabId: tab.id, url: 'http://127.0.0.1:8797/a/two' }
      ])
    )
    // Still one tab, now on the new page; the second call only focuses the same window.
    expect($previewTabs.get().map(item => [item.id, item.target.url])).toEqual([
      [tab.id, 'http://127.0.0.1:8797/a/two']
    ])
    expect(openBrowserWindow.mock.calls).toEqual([[tab.id], [tab.id]])
  })

  it('OFF: docks in the side pane as before', async () => {
    window.localStorage.removeItem(AGENT_PREVIEW_POPOUT_KEY)
    render(<Harness />)

    await emitOpen('http://127.0.0.1:8797/a/one')

    await waitFor(() => expect($previewTabs.get()).toHaveLength(1))
    expect(openBrowserWindow).not.toHaveBeenCalled()
    expect($poppedBrowserTabIds.get().size).toBe(0)
    expect($rightRailActiveTabId.get()).toBe($previewTabs.get()[0].id)
  })

  it('a file target stays in the pane', async () => {
    render(<Harness />)

    await emitOpen('/tmp/mock.html')

    await waitFor(() => expect($previewTabs.get().map(tab => tab.target.kind)).toEqual(['file']))
    expect(openBrowserWindow).not.toHaveBeenCalled()
  })

  it('falls back to the pane when this shell cannot open Browser windows', async () => {
    installBridge({ popOut: false })
    render(<Harness />)

    await emitOpen('http://127.0.0.1:8797/a/one')

    await waitFor(() => expect($previewTabs.get()).toHaveLength(1))
    expect(openBrowserWindow).not.toHaveBeenCalled()
    expect($poppedBrowserTabIds.get().size).toBe(0)
  })

  it('a background tile agent never spawns a window over the chat on screen', async () => {
    const { $sessionTiles } = await import('@/store/session-states')
    const tiles = $sessionTiles.get()

    $sessionTiles.set([{ dir: 'right', runtimeId: 'tile-runtime', storedSessionId: 'stored-tile' }])
    render(<Harness />)

    try {
      await emitOpen('http://127.0.0.1:8797/a/tile', 'tile-runtime')

      await waitFor(() => expect($previewTabs.get()).toHaveLength(1))
      expect(openBrowserWindow).not.toHaveBeenCalled()
    } finally {
      $sessionTiles.set(tiles)
    }
  })
})
