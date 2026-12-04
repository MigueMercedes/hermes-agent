// Mic level envelopes for barge-in tests, in the monitor's byte-domain level
// (0..1, the voice-level-meter output). Each is a list of [durationMs, level]
// segments, shaped after what a laptop mic hears in a room with the reply
// playing over speakers and no headset (the 4-dic report: door, window and
// movement noises cut turn after turn).

export type LevelEnvelope = readonly (readonly [durationMs: number, level: number])[]

/** Background of a quiet room. */
export const QUIET_ROOM_LEVEL = 0.02

/** A door closing: a sharp hit that decays in ~300 ms. */
export const DOOR_SLAM: LevelEnvelope = [
  [40, 0.55],
  [60, 0.35],
  [80, 0.18],
  [120, 0.09]
]

/** A window or blind rattling: loud, flat, about a third of a second. */
export const WINDOW_RATTLE: LevelEnvelope = [[350, 0.3]]

/** Moving in a chair / clothes rustle: low and long. */
export const MOVEMENT_RUSTLE: LevelEnvelope = [[600, 0.1]]

/** Our own reply bleeding from the speakers into the mic (echo canceller on). */
export const TTS_SPEAKER_BLEED: LevelEnvelope = [[1_500, 0.12]]

/** "Espera, no, hazlo de otra forma": syllables with short intra-word dips. */
export const SPOKEN_PHRASE: LevelEnvelope = Array.from({ length: 7 }, () => [
  [160, 0.32],
  [40, 0.06]
] as const).flat()
