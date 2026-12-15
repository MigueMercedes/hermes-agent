/**
 * Devbox patch (desktop-media-links-system-player): a click on a labelled
 * local video/audio link must reach the main process's openLocalPath
 * (`shell.openPath` → the system player), never openFile, which reveals the
 * file in the file manager (`shell.showItemInFolder`). Feeds the renderer's
 * real open target through the real openExternalUrl route with fake deps.
 */

import assert from 'node:assert/strict'

import { test } from 'vitest'

import { type ExternalOpenDeps, openExternalUrl } from '../../electron/external-open'

import { systemPlayerOpenTarget } from './media-system-player'

function makeDeps() {
  const calls = { external: [] as string[], file: [] as string[], local: [] as string[] }

  const deps: ExternalOpenDeps = {
    isWsl: false,
    spawn: () => {
      throw new Error('not used')
    },
    openExternal: async url => {
      calls.external.push(url)
    },
    openFile: async raw => {
      calls.file.push(raw)
    },
    openLocalPath: async raw => {
      calls.local.push(raw)

      return true
    },
    notifyFailure: () => undefined,
    log: () => undefined
  }

  return { calls, deps }
}

for (const [href, native] of [
  ['file:///tmp/standup/x.mp4', '/tmp/standup/x.mp4'],
  ['/tmp/demo.webm', '/tmp/demo.webm'],
  ['file:///tmp/voice%20note.mp3', '/tmp/voice note.mp3'],
  ['~/My Videos/a b.mp4', '~/My Videos/a b.mp4'],
  ['file:///C:/Users/m/clip.mp4', 'C:\\Users\\m\\clip.mp4']
] as const) {
  test(`${href} opens with the system player (openLocalPath), not the file manager`, async () => {
    const { calls, deps } = makeDeps()
    const target = systemPlayerOpenTarget(href)

    assert.equal(target, native)
    assert.deepEqual(await openExternalUrl(target ?? '', deps), { ok: true })
    assert.deepEqual(calls.local, [native])
    assert.deepEqual(calls.file, [])
    assert.deepEqual(calls.external, [])
  })
}

test('why the native path: main sends a file:// URL to openFile (reveal in the file manager)', async () => {
  const { calls, deps } = makeDeps()

  await openExternalUrl('file:///tmp/standup/x.mp4', deps)

  assert.deepEqual(calls.file, ['file:///tmp/standup/x.mp4'])
  assert.deepEqual(calls.local, [])
})

test('no local open target for a URL that does not name a native path', () => {
  assert.equal(systemPlayerOpenTarget('file:///tmp/a%2Fb.mp4'), null)
  assert.equal(systemPlayerOpenTarget('https://example.com/x.mp4'), null)
})
