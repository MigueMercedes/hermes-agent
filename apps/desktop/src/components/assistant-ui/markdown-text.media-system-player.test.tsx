import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mediaMarkdownHref } from '@/lib/media'
import { setMediaLinksSystemPlayer } from '@/store/media-links-system-player'

import { MarkdownTextContent } from './markdown-text'

// Devbox patch: a labelled link to a LOCAL video/audio file opens in the OS
// default player (Electron cannot decode H.264, so the inline player is a
// dead end). `MEDIA:` deliveries keep the inline player; other kinds and the
// toggle-off state behave as upstream.
describe('MarkdownLink local media → system player', () => {
  const openExternal = vi.fn(async (_href: string) => undefined)
  let originalDesktop: typeof window.hermesDesktop

  beforeEach(() => {
    openExternal.mockClear()
    originalDesktop = window.hermesDesktop
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { openExternal } })
    window.localStorage.clear()
    setMediaLinksSystemPlayer(true)
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: originalDesktop })
  })

  // The NATIVE path, never a `file://` URL: main routes `file:` URLs to
  // openFile (reveal in the file manager), native paths to shell.openPath.
  it.each([
    ['file:///tmp/standup/x.mp4', '/tmp/standup/x.mp4'],
    ['/tmp/demo.webm', '/tmp/demo.webm'],
    ['file:///tmp/voice%20note.mp3', '/tmp/voice note.mp3']
  ])('opens %s with the system app on click, no player', async (href, expected) => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={`Notes: [the clip](${href})`} />)

    fireEvent.click(await screen.findByText('the clip'))

    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith(expected)
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('audio')).toBeNull()
  })

  it('handles ~/ and angle-bracket paths with spaces', async () => {
    render(<MarkdownTextContent isRunning={false} text={'[a](<~/My Videos/a b.mp4>)'} />)

    fireEvent.click(await screen.findByText('a'))

    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith('~/My Videos/a b.mp4')
  })

  it('keeps the inline player for a MEDIA: delivery (#media: href)', async () => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={`[demo.mp4](${mediaMarkdownHref('/tmp/demo.mp4')})`} />)

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('leaves images, markdown and html links as before', async () => {
    const { container } = render(
      <MarkdownTextContent isRunning={false} text={'[p](/tmp/a.png) [n](/tmp/n.md) [h](/tmp/page.html)'} />
    )

    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(screen.getAllByRole('button', { name: 'Open preview' }).length).toBeGreaterThanOrEqual(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('toggle off = upstream inline player', async () => {
    setMediaLinksSystemPlayer(false)
    const { container } = render(<MarkdownTextContent isRunning={false} text="[clip](/tmp/demo.mp4)" />)

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(openExternal).not.toHaveBeenCalled()
  })
})
