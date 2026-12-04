import { useStore } from '@nanostores/react'
import { useEffect, useRef } from 'react'

import { hasSpokenBlock } from '@/lib/spoken-block'
import { releaseUnplayedSpokenReply, spokenReplyOf, spokenSegmentKey } from '@/lib/spoken-reply'
import { playSpeechText, stopVoicePlayback } from '@/lib/voice-playback'
import { ownsAmbientCue } from '@/store/ambient'
import { notifyError } from '@/store/notifications'
import { $voiceConversationsActive, $voicePlayback } from '@/store/voice-playback'
import { $autoSpeakReplies } from '@/store/voice-prefs'

import { useComposerScope } from '../scope'

interface AutoSpeakReply {
  id: string
  pending: boolean
  text: string
  /** Text that identifies this message within its turn: the bubble's last text
   *  part. Hydration folds a tool-call turn into one bubble whose full text
   *  changes, but whose last text part is still this message. Defaults to `text`. */
  segmentText?: string
  /** Survives the live-id rewrite. Absent callers still speak; they just cannot join an in-flight play. */
  turnKey?: string
  /** When the user message that owns this reply was sent (epoch seconds). A
   *  turn sent before read-aloud was turned on is never read: muting drops. */
  turnStartedAt?: number
}

// Turns this window speaks for. The window that wins a turn's first message
// voices every later message of that turn, so a second, idle window cannot
// start the final reply over the first window's progress update.
const OWNED_TURNS_MAX = 64
const ownedTurns = new Set<string>()
const pendingTurnClaims = new Map<string, Promise<boolean>>()

async function claimSpeech(turnKey: string | undefined, claimKey: string): Promise<boolean> {
  if (turnKey && !ownedTurns.has(turnKey)) {
    let claim = pendingTurnClaims.get(turnKey)

    if (!claim) {
      // An interim and final can arrive before the first IPC claim settles.
      // They share this window's turn claim, but still claim each message separately.
      claim = ownsAmbientCue(`speak:turn:${turnKey}`)
        .then(owns => {
          if (pendingTurnClaims.get(turnKey) !== claim) {
            return false
          }

          if (owns) {
            ownedTurns.add(turnKey)

            if (ownedTurns.size > OWNED_TURNS_MAX) {
              ownedTurns.delete(ownedTurns.values().next().value!)
            }
          }

          return owns
        })
        .finally(() => {
          if (pendingTurnClaims.get(turnKey) === claim) {
            pendingTurnClaims.delete(turnKey)
          }
        })
      pendingTurnClaims.set(turnKey, claim)
    }

    if (!(await claim)) {
      return false
    }
  }

  return ownsAmbientCue(claimKey)
}

export function clearOwnedSpeechTurnsForTests(): void {
  ownedTurns.clear()
  pendingTurnClaims.clear()
}

interface UseAutoSpeakReplies {
  conversationActive: boolean
  failureLabel: string
  /** Mark the current last reply spoken — shared dedupe with the conversation consumer. */
  markSpoken: () => void
  /** Latest completed assistant reply, or null; `pending` true while still streaming. */
  pendingReply: () => AutoSpeakReply | null
  /** Re-arm on session switch so opening a chat never reads its existing last reply. */
  sessionId: string | null | undefined
}

// Replies auto-speak started reading. Turning read-aloud off (here or in another
// window) silences one of these mid-clip; a reply the user started by hand from
// the message's own button keeps playing.
const autoStartedReplies = new Set<string>()

// When read-aloud was last turned on in this renderer (epoch seconds). Shared by
// every composer and kept across chat switches and remounts: only turning
// read-aloud on moves it, so a turn sent before leaving a chat is still read
// when its reply lands after coming back.
let readAloudOnSince: number | null = null

$autoSpeakReplies.listen(on => {
  readAloudOnSince = on ? Date.now() / 1000 : null
})

function readAloudEnabledAt(): number {
  // Already on when this renderer started: count from the first composer.
  readAloudOnSince ??= Date.now() / 1000

  return readAloudOnSince
}

/**
 * Pure-TTS auto-speak: when `voice.auto_tts` is on, read each completed assistant
 * turn aloud — no dictation, no conversation loop. Never overlaps clips: a reply
 * landing mid-playback is held and spoken on the playback-idle edge. Always reads
 * the latest reply, so a backlog collapses to the newest.
 *
 * One speaker, and muting drops (never queues):
 * - only turns SENT after read-aloud was turned on are read. A reply that arrived
 *   while it was off, or that a lagging view (a background window, a second
 *   client) only receives later, never plays; turning it on mid-reply leaves
 *   that reply silent and reads the next turn.
 * - while a voice conversation runs anywhere in this renderer, it is the only
 *   speaker: read-aloud consumes the turn instead of holding it.
 * - a reply that opens with a `<spoken>` block answers a voice-conversation turn
 *   (the block is only requested on voice turns), possibly in another client:
 *   read-aloud leaves it to that conversation.
 */
export function useAutoSpeakReplies({
  conversationActive,
  failureLabel,
  markSpoken,
  pendingReply,
  sessionId
}: UseAutoSpeakReplies) {
  const enabled = useStore($autoSpeakReplies)
  // Wake on THIS composer's transcript: a tile subscribed to the primary's
  // would never fire on its own replies (and would fire on someone else's).
  const { $messages, connectionId, profile } = useComposerScope()
  const latest = useRef({ connectionId, conversationActive, failureLabel, markSpoken, pendingReply, profile })
  latest.current = { connectionId, conversationActive, failureLabel, markSpoken, pendingReply, profile }
  useEffect(() => {
    if (!enabled) {
      const playback = $voicePlayback.get()

      if (
        playback.status !== 'idle' &&
        playback.source === 'read-aloud' &&
        playback.messageId !== null &&
        autoStartedReplies.has(playback.messageId)
      ) {
        stopVoicePlayback()
      }

      autoStartedReplies.clear()

      return undefined
    }

    // Don't read whatever reply already sits at the bottom when the toggle flips
    // on (or a chat opens) — consume it so only later replies are spoken.
    latest.current.markSpoken()

    // Turns sent before this moment are never read (see the hook doc).
    const enabledAt = readAloudEnabledAt()
    // Turns another speaker owns. Remembered so a later bubble of the same turn
    // (after a tool call) or the end of the conversation never releases them.
    const droppedTurns = new Set<string>()
    let attemptSeq = 0

    const speakLatest = () => {
      const { connectionId, conversationActive, failureLabel, markSpoken, pendingReply, profile } = latest.current
      const reply = pendingReply()

      if (!reply) {
        return
      }

      const turn = reply.turnKey ?? reply.id
      const conversing = conversationActive || $voiceConversationsActive.get() > 0

      if (
        conversing ||
        hasSpokenBlock(reply.text) ||
        (reply.turnStartedAt !== undefined && reply.turnStartedAt < enabledAt)
      ) {
        droppedTurns.add(turn)
      }

      if (droppedTurns.has(turn)) {
        // A live conversation marks what it speaks itself (it feeds from that
        // anchor); marking under it would cut the reply it is still reading.
        if (!reply.pending && !conversing) {
          markSpoken()
        }

        return
      }

      if ($voicePlayback.get().status !== 'idle' || reply.pending) {
        return
      }

      const attempt = ++attemptSeq

      markSpoken()
      const marked = spokenReplyOf(sessionId)
      // Only one window voices a turn when the same chat is open in several:
      // the turn's owner (see claimSpeech), then once per message. Keys are the
      // turn and its message text, not the row id: hydration rewrites the row
      // id, and a second claim would start a second clip. A turn with tool
      // calls speaks several messages, so the turn alone would let the first
      // message's claim refuse the final reply.
      const segmentKey = reply.turnKey ? spokenSegmentKey(reply.turnKey, reply.segmentText ?? reply.text) : null
      const claimKey = `speak:${segmentKey ?? reply.id}`

      void claimSpeech(reply.turnKey, claimKey).then(owns => {
        if (attempt !== attemptSeq) {
          return
        }

        if (!owns) {
          // Another window owns this turn, or this message was already voiced.
          console.debug('[auto-speak] claim already taken', claimKey)

          return
        }

        autoStartedReplies.add(reply.id)

        void playSpeechText(reply.text, {
          connectionId,
          messageId: reply.id,
          profile,
          source: 'read-aloud',
          ...(segmentKey ? { turnKey: segmentKey } : {})
        }).then(
          started => {
            if (!started && attempt === attemptSeq) {
              releaseUnplayedSpokenReply(sessionId, marked)
            }
          },
          error => {
            if (attempt === attemptSeq) {
              releaseUnplayedSpokenReply(sessionId, marked)
              notifyError(error, failureLabel)
            }
          }
        )
      })
    }

    // Re-check on a reply completing ($messages) and on the prior clip ending
    // ($voicePlayback → idle), which frees us to read the next held reply.
    const stops = [$messages.subscribe(speakLatest), $voicePlayback.listen(speakLatest)]

    return () => {
      attemptSeq += 1
      stops.forEach(f => f())
    }
  }, [$messages, enabled, sessionId])
}
