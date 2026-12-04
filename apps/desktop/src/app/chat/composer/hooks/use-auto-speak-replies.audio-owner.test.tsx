// One speaker, and muting drops: «Read replies aloud» never reads a reply that
// arrived while it was off, never reads a turn a voice conversation owns, and
// never plays a backlog. Report (4-dic): read-aloud off during a voice
// conversation, two turns; turning it on later played BOTH old replies one
// after the other, from a second client whose view of the chat caught up late.

import { act, cleanup, renderHook } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { assistantTextPart, type ChatMessage, chatMessageText } from '@/lib/chat-messages'
import {
  assistantTurnKey,
  clearSpokenRepliesForTests,
  markAssistantIdSpoken,
  resolveSpokenReply
} from '@/lib/spoken-reply'
import { playSpeechText } from '@/lib/voice-playback'
import { retainVoiceConversationAudio, setVoicePlaybackState } from '@/store/voice-playback'
import { $autoSpeakReplies } from '@/store/voice-prefs'

import { ComposerScopeProvider, MAIN_COMPOSER_SCOPE } from '../scope'

import { clearOwnedSpeechTurnsForTests, useAutoSpeakReplies } from './use-auto-speak-replies'

vi.mock('@/lib/voice-playback', () => ({
  playSpeechText: vi.fn(async () => true),
  stopVoicePlayback: vi.fn()
}))

const SESSION = 'session-owner'
const IDLE = { audioElement: null, messageId: null, sequence: 0, source: null, status: 'idle' as const }
const now = () => Date.now() / 1000

const user = (id: string, timestamp: number): ChatMessage => ({
  id,
  parts: [{ text: 'hola', type: 'text' }],
  role: 'user',
  timestamp
})

const assistant = (id: string, text: string, pending = false): ChatMessage => ({
  id,
  parts: [assistantTextPart(text)],
  pending,
  role: 'assistant'
})

let rerenderLast: () => void = () => undefined

/** The composer's real selector (use-composer-voice `pendingResponse`). The
 *  hook's `sessionId` is read from `session` on every render (chat switch). */
function mount(session: { id: string } = { id: SESSION }) {
  const $messages = atom<ChatMessage[]>([])

  const pendingReply = () => {
    const messages = $messages.get()
    const last = messages.findLast(m => m.role === 'assistant' && !m.hidden)
    const spoken = resolveSpokenReply(SESSION, messages)

    if (!last || last.id === spoken?.id) {
      return null
    }

    const lastIndex = messages.lastIndexOf(last)
    const owner = messages.slice(0, lastIndex).findLast(m => m.role === 'user')

    return {
      id: last.id,
      pending: Boolean(last.pending),
      text: chatMessageText(last).trim(),
      turnKey: assistantTurnKey(SESSION, messages, last.id),
      turnStartedAt: owner?.timestamp
    }
  }

  const markSpoken = () => {
    const messages = $messages.get()
    const last = messages.findLast(m => m.role === 'assistant' && !m.hidden)

    if (last) {
      markAssistantIdSpoken(SESSION, messages, last.id)
    }
  }

  const view = renderHook(
    () =>
      useAutoSpeakReplies({
        conversationActive: false,
        failureLabel: 'failed',
        markSpoken,
        pendingReply,
        sessionId: session.id
      }),
    {
      wrapper: ({ children }) => (
        <ComposerScopeProvider value={{ ...MAIN_COMPOSER_SCOPE, $messages }}>{children}</ComposerScopeProvider>
      )
    }
  )

  rerenderLast = () => view.rerender()

  return $messages
}

const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 20)))

describe('read-aloud: one speaker, muting drops', () => {
  beforeEach(() => {
    setVoicePlaybackState({ ...IDLE })
  })

  afterEach(() => {
    cleanup()
    clearSpokenRepliesForTests()
    clearOwnedSpeechTurnsForTests()
    $autoSpeakReplies.set(false)
    setVoicePlaybackState({ ...IDLE })
    vi.clearAllMocks()
  })

  it('reads a turn sent after it was turned on', async () => {
    const $messages = mount()

    await act(async () => $autoSpeakReplies.set(true))
    await act(async () => $messages.set([user('u1', now() + 1), assistant('a1', 'Listo.', true)]))
    await act(async () => $messages.set([user('u1', now() + 1), assistant('a1', 'Listo.')]))
    await settle()

    expect(playSpeechText).toHaveBeenCalledTimes(1)
  })

  it('switching chats while a turn is in flight keeps it: its reply is read on coming back', async () => {
    const session = { id: SESSION }
    const $messages = mount(session)

    await act(async () => $autoSpeakReplies.set(true))
    // Sent while read-aloud is on, then the user looks at another chat.
    const turn = [user('u1', now())]

    await act(async () => $messages.set(turn))
    await settle()
    session.id = 'session-other'
    await act(async () => rerenderLast())
    await settle()
    session.id = SESSION
    await act(async () => rerenderLast())
    await act(async () => $messages.set([...turn, assistant('a1', 'Hecho.', true)]))
    await act(async () => $messages.set([...turn, assistant('a1', 'Hecho.')]))
    await settle()

    expect(playSpeechText).toHaveBeenCalledTimes(1)
  })

  it('never reads replies to turns sent while it was off, even when this view catches up later', async () => {
    const $messages = mount()
    const sentWhileOff = now() - 60

    await act(async () => $autoSpeakReplies.set(true))
    // A second window/client whose transcript lags: the two old turns land now.
    await act(async () => $messages.set([user('u1', sentWhileOff), assistant('a1', 'Te escucho perfecto.')]))
    await settle()
    await act(async () =>
      $messages.set([
        user('u1', sentWhileOff),
        assistant('a1', 'Te escucho perfecto.'),
        user('u2', sentWhileOff + 5),
        assistant('a2', 'Sí, te escucho otra vez.')
      ])
    )
    await settle()

    expect(playSpeechText).not.toHaveBeenCalled()
  })

  it('turned on mid-reply: that reply stays silent, the next turn is read', async () => {
    const $messages = mount()
    const before = [user('u1', now() - 2)]

    await act(async () => $messages.set([...before, assistant('a1', 'Primera parte', true)]))
    await act(async () => $autoSpeakReplies.set(true))
    await act(async () => $messages.set([...before, assistant('a1', 'Primera parte y el final.')]))
    await settle()

    expect(playSpeechText).not.toHaveBeenCalled()

    const next = [...before, assistant('a1', 'Primera parte y el final.'), user('u2', now() + 1)]

    await act(async () => $messages.set([...next, assistant('a2', 'Segunda.', true)]))
    await act(async () => $messages.set([...next, assistant('a2', 'Segunda.')]))
    await settle()

    expect(playSpeechText).toHaveBeenCalledTimes(1)
    expect(vi.mocked(playSpeechText).mock.calls[0]?.[0]).toBe('Segunda.')
  })

  it('a voice conversation anywhere in this window owns the speaker; what read-aloud skipped never plays later', async () => {
    const $messages = mount()

    await act(async () => $autoSpeakReplies.set(true))
    const release = retainVoiceConversationAudio()
    const turn = [user('u1', now() + 1)]

    await act(async () => $messages.set([...turn, assistant('a1', 'Respuesta de la llamada.', true)]))
    await act(async () => $messages.set([...turn, assistant('a1', 'Respuesta de la llamada.')]))
    await settle()

    expect(playSpeechText).not.toHaveBeenCalled()

    release()
    // Any later wake-up (a re-render, the playback-idle edge) must not replay it.
    await act(async () => $messages.set([...$messages.get()]))
    await act(async () => setVoicePlaybackState({ ...IDLE, sequence: 1 }))
    await settle()

    expect(playSpeechText).not.toHaveBeenCalled()
  })

  it('never auto-reads a reply that opens with a spoken block (a voice-conversation turn, maybe from another client)', async () => {
    const $messages = mount()

    await act(async () => $autoSpeakReplies.set(true))
    const turn = [user('u1', now() + 1)]
    const text = '<spoken>Te escucho perfecto.</spoken>\n\nPrueba recibida.'

    await act(async () => $messages.set([...turn, assistant('a1', text, true)]))
    await act(async () => $messages.set([...turn, assistant('a1', text)]))
    await settle()

    expect(playSpeechText).not.toHaveBeenCalled()
  })
})
