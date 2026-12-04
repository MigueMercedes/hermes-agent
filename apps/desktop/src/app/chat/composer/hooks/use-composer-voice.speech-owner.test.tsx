import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { atom, type WritableAtom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { assistantTextPart, type ChatMessage } from '@/lib/chat-messages'
import { clearSpokenRepliesForTests } from '@/lib/spoken-reply'
import { $voicePlayback, setVoicePlaybackState } from '@/store/voice-playback'
import { $autoSpeakReplies } from '@/store/voice-prefs'

import { clearOwnedSpeechTurnsForTests } from './use-auto-speak-replies'
import { useComposerVoice } from './use-composer-voice'

// One audio owner: a voice conversation and «Read replies aloud» share the
// speaker. Replies that arrive while speech is off are never spoken later, a
// new turn never replays an older one, and the conversation speaks only its
// current turn. Real conversation loop + auto-speak + spoken-reply anchor;
// only the audio itself (voice-playback) and the mic are faked.

const mocks = vi.hoisted(() => ({
  $messages: null as unknown as WritableAtom<ChatMessage[]>,
  played: [] as Array<{ source: string; text: string }>,
  streamed: [] as Array<{ finished: boolean; text: string }>,
  stops: 0
}))

vi.mock('@/lib/voice-playback', () => ({
  markVoicePlaybackInterrupted: vi.fn(),
  playSpeechText: vi.fn(async (text: string, options: { source: string }) => {
    mocks.played.push({ source: options.source, text })

    return true
  }),
  startSpeechStream: vi.fn(async () => {
    const record = { finished: false, text: '' }
    mocks.streamed.push(record)
    let settle: (value: 'done') => void = () => undefined
    const done = new Promise<'done'>(resolve => (settle = resolve))

    return {
      append: (text: string) => {
        record.text += text
      },
      done,
      finish: () => {
        record.finished = true
        settle('done')
      },
      flush: () => undefined
    }
  }),
  stopVoicePlayback: vi.fn(() => {
    mocks.stops += 1
  }),
  takeVoicePlaybackInterrupted: vi.fn(() => false)
}))

const micHandle = {
  cancel: vi.fn(),
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ audio: new Blob(['q'], { type: 'audio/webm' }), durationMs: 900, heardSpeech: true }))
}

vi.mock('./use-mic-recorder', () => ({
  useMicRecorder: () => ({
    handle: micHandle,
    levelStore: { get: () => 0, listen: () => () => {}, set: () => {} },
    recording: false
  })
}))

vi.mock('@/lib/voice-barge-in', () => ({ monitorSpeechDuringPlayback: () => () => undefined }))
vi.mock('@/lib/thinking-sound', () => ({ startThinkingSound: vi.fn(), stopThinkingSound: vi.fn() }))
vi.mock('@/lib/stt-lease', () => ({ syncSttLease: vi.fn(async () => undefined), VOICE_INPUT_LEASE: 'stt' }))
vi.mock('@/lib/tts-lease', () => ({
  CONVERSATION_LEASE: 'conversation',
  READ_ALOUD_LEASE: 'read-aloud',
  syncTtsLease: vi.fn(async () => undefined)
}))
vi.mock('@/lib/haptics', () => ({ triggerHaptic: vi.fn() }))
vi.mock('@/lib/wake-indicator', () => ({ clearWakeIndicator: vi.fn(), syncWakeIndicatorWithVoice: vi.fn(() => false) }))
vi.mock('@/store/ambient', () => ({ ownsAmbientCue: vi.fn(async () => true) }))
vi.mock('@/store/composer', () => ({
  $voiceConversationStartRequest: atom(null),
  takeVoiceConversationStart: vi.fn(() => false)
}))
vi.mock('@/store/composer-input-history', () => ({ resetBrowseState: vi.fn() }))
vi.mock('@/store/desktop-metrics', () => ({ recordFeatureUse: vi.fn() }))
vi.mock('@/store/gateway', () => ({ $gateway: { get: () => null } }))
vi.mock('@/store/notifications', () => ({ notify: vi.fn(), notifyError: vi.fn() }))
vi.mock('@/store/voice-live', () => ({
  $voiceLiveStatus: { get: () => null },
  refreshVoiceLiveStatus: vi.fn(async () => undefined),
  selectedVoiceChatMode: () => 'chained'
}))
vi.mock('@/store/wake-word', () => ({ resumeWakeAfterVoice: vi.fn(async () => undefined) }))
vi.mock('@/store/voice-stream-paint', () => ({ retainVoiceStreamPaint: () => () => undefined }))
vi.mock('../floating-target', () => ({ pinFloatingComposerCapture: () => () => undefined }))
vi.mock('../focus', () => ({
  onComposerDictationRequest: vi.fn(() => () => undefined),
  onComposerVoiceToggleRequest: vi.fn(() => () => undefined)
}))
vi.mock('../scope', () => ({
  useComposerScope: () => ({ $messages: mocks.$messages, connectionId: null, profile: null }),
  useComposerSurfaceId: () => null
}))
vi.mock('./use-voice-recorder', () => ({
  useVoiceRecorder: () => ({
    dictate: vi.fn(),
    voiceActivityState: {
      elapsedSeconds: 0,
      levelStore: { get: () => 0, listen: () => () => {}, set: () => {} },
      status: 'idle'
    },
    voiceStatus: 'idle'
  })
}))
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      assistant: { thread: { readAloudFailed: '' } },
      notifications: {
        voice: {
          configureSpeechToText: '',
          couldNotStartSession: '',
          liveUnavailable: () => '',
          microphoneFailed: '',
          playbackFailed: '',
          recordingFailed: '',
          sayStopToEnd: () => '',
          transcriptionFailed: '',
          unavailable: ''
        }
      },
      settings: { config: { autosaveFailed: '' } }
    }
  })
}))

const SESSION = 'session-voice'
const IDLE = { audioElement: null, messageId: null, sequence: 0, source: null, status: 'idle' as const }

const user = (id: string, text: string): ChatMessage => ({ id, parts: [{ text, type: 'text' }], role: 'user' })

const assistant = (id: string, text: string, pending = false): ChatMessage => ({
  id,
  parts: [assistantTextPart(text)],
  pending,
  role: 'assistant'
})

const REPLY_1 = '<spoken>Te escucho perfecto, uno, dos, tres.</spoken>\n\nPrueba recibida.'
const REPLY_2 = '<spoken>Sí, te escucho otra vez.</spoken>\n\nRecibido de nuevo.'

function renderVoice() {
  let turn = 0

  const onSubmit = vi.fn(async (text: string) => {
    turn += 1
    mocks.$messages.set([...mocks.$messages.get(), user(`user-${turn}`, text)])
    hook.rerender({ busy: true })

    return true
  })

  const hook = renderHook(
    ({ busy }: { busy: boolean }) =>
      useComposerVoice({
        busy,
        clearDraft: vi.fn(),
        disabled: false,
        focusInput: vi.fn(),
        insertText: vi.fn(),
        maxRecordingSeconds: 60,
        onSubmit,
        onTranscribeAudio: vi.fn(async () => 'probando 1, 2, 3'),
        sessionId: SESSION,
        target: 'main'
      }),
    { initialProps: { busy: false } }
  )

  /** One spoken turn: the user talks, the reply streams, then the turn ends. */
  const voiceTurn = async (id: string, reply: string, { midReply }: { midReply?: () => void } = {}) => {
    await waitFor(() => expect(hook.result.current.conversation.status).toBe('listening'))
    await act(async () => {
      hook.result.current.conversation.stopTurn()
    })
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(turn > 0 ? turn : 1))
    const half = reply.slice(0, 20)

    await act(async () => {
      mocks.$messages.set([...mocks.$messages.get(), assistant(`assistant-stream-${id}`, half, true)])
    })
    await act(async () => {
      midReply?.()
    })
    await act(async () => {
      const rows = mocks.$messages.get().slice(0, -1)
      mocks.$messages.set([...rows, assistant(`assistant-stream-${id}`, reply, true)])
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    await act(async () => {
      // Turn sealed; hydration rewrites the live id to the durable one.
      const rows = mocks.$messages.get().slice(0, -1)
      mocks.$messages.set([...rows, assistant(id, reply)])
      hook.rerender({ busy: false })
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
  }

  return { hook, onSubmit, voiceTurn }
}

const spokenTexts = () => [
  ...mocks.played.map(play => play.text),
  ...mocks.streamed.map(stream => stream.text).filter(Boolean)
]

describe('one audio owner: voice conversation × «Read replies aloud»', () => {
  beforeEach(() => {
    mocks.$messages = atom<ChatMessage[]>([])
    mocks.played.length = 0
    mocks.streamed.length = 0
    mocks.stops = 0
    setVoicePlaybackState({ ...IDLE })
  })

  afterEach(() => {
    cleanup()
    clearSpokenRepliesForTests()
    clearOwnedSpeechTurnsForTests()
    $autoSpeakReplies.set(false)
    vi.clearAllMocks()
  })

  it('replies that arrived with speech off are never spoken when speech is turned on', async () => {
    $autoSpeakReplies.set(false)
    const { hook, voiceTurn } = renderVoice()

    await act(async () => {
      hook.result.current.startConversation()
    })
    await voiceTurn('reply-1', REPLY_1)
    await voiceTurn('reply-2', REPLY_2)

    expect(spokenTexts()).toEqual([])

    await act(async () => {
      $autoSpeakReplies.set(true)
      await new Promise(resolve => setTimeout(resolve, 400))
    })

    expect(spokenTexts()).toEqual([])
    expect($voicePlayback.get().status).toBe('idle')
  })

  it('speaks each turn once, only its spoken block, when speech is on', async () => {
    $autoSpeakReplies.set(true)
    const { hook, voiceTurn } = renderVoice()

    await act(async () => {
      hook.result.current.startConversation()
    })
    await voiceTurn('reply-1', REPLY_1)
    await voiceTurn('reply-2', REPLY_2)

    expect(spokenTexts()).toEqual(['Te escucho perfecto, uno, dos, tres.', 'Sí, te escucho otra vez.'])
  })

  it('speech turned on mid-reply: that reply stays silent, the next turn speaks', async () => {
    $autoSpeakReplies.set(false)
    const { hook, voiceTurn } = renderVoice()

    await act(async () => {
      hook.result.current.startConversation()
    })
    await voiceTurn('reply-1', REPLY_1)
    await voiceTurn('reply-2', REPLY_2, { midReply: () => $autoSpeakReplies.set(true) })

    expect(spokenTexts()).toEqual([])

    await voiceTurn('reply-3', '<spoken>Tercera.</spoken>\n\nTres.')

    expect(spokenTexts()).toEqual(['Tercera.'])
  })

  it('a new voice turn silences audio still playing from an older reply', async () => {
    $autoSpeakReplies.set(false)
    const { hook, onSubmit, voiceTurn } = renderVoice()
    const stopsAtSubmit: number[] = []

    onSubmit.mockImplementationOnce(async (text: string) => {
      stopsAtSubmit.push(mocks.stops)
      mocks.$messages.set([...mocks.$messages.get(), user('user-1', text)])
      hook.rerender({ busy: true })

      return true
    })

    await act(async () => {
      hook.result.current.startConversation()
    })
    // An older reply is still being read (read-aloud, a message's own button…).
    setVoicePlaybackState({ ...IDLE, messageId: 'old', source: 'read-aloud', status: 'speaking' })
    const stopsBefore = mocks.stops

    await voiceTurn('reply-1', REPLY_1)

    expect(stopsAtSubmit[0]).toBeGreaterThan(stopsBefore)
  })

  it('turning speech off while the conversation speaks cuts the reply now', async () => {
    $autoSpeakReplies.set(true)
    const { hook, voiceTurn } = renderVoice()
    let stopsBeforeMute = 0

    await act(async () => {
      hook.result.current.startConversation()
    })
    await voiceTurn('reply-1', REPLY_1, {
      midReply: () => {
        stopsBeforeMute = mocks.stops
        $autoSpeakReplies.set(false)
      }
    })

    expect(mocks.stops).toBeGreaterThan(stopsBeforeMute)
  })
})
