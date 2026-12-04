import { atom } from 'nanostores'

export type VoicePlaybackSource = 'read-aloud' | 'voice-conversation'
export type VoicePlaybackStatus = 'idle' | 'preparing' | 'speaking'

export interface VoicePlaybackState {
  audioElement: HTMLAudioElement | null
  messageId: string | null
  sequence: number
  source: VoicePlaybackSource | null
  status: VoicePlaybackStatus
}

export const $voicePlayback = atom<VoicePlaybackState>({
  audioElement: null,
  messageId: null,
  sequence: 0,
  source: null,
  status: 'idle'
})

export function setVoicePlaybackState(next: VoicePlaybackState) {
  $voicePlayback.set(next)
}

/** Voice conversations live in this renderer (any composer, any tile). While
 *  one runs it is the only speaker: read-aloud drops replies instead of
 *  holding them, so nothing it skipped plays after the conversation. */
export const $voiceConversationsActive = atom(0)

export function retainVoiceConversationAudio(): () => void {
  let released = false
  $voiceConversationsActive.set($voiceConversationsActive.get() + 1)

  return () => {
    if (!released) {
      released = true
      $voiceConversationsActive.set($voiceConversationsActive.get() - 1)
    }
  }
}
