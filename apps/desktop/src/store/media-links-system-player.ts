import { atom } from 'nanostores'

import { persistBoolean, storedBoolean } from '@/lib/storage'

/**
 * «Open local video/audio links in the system player» — a machine-level UI
 * preference (shared through ui-preferences.json, see
 * `lib/ui-preferences/keys.ts`), ON by default. Electron cannot decode H.264,
 * so the inline player is a dead end for most videos. While on, a click on a
 * labelled markdown link to a LOCAL video/audio file (`[clip](file:///x.mp4)`,
 * `~/x.mp3`, `/x.webm`) opens the file with the system default app. `MEDIA:`
 * deliveries keep their inline player; images, html, md and pdf are untouched.
 * Off: links behave as upstream (inline player).
 */
export const MEDIA_LINKS_SYSTEM_PLAYER_KEY = 'hermes.desktop.mediaLinksSystemPlayer'

export const $mediaLinksSystemPlayer = atom<boolean>(
  typeof window === 'undefined' ? true : storedBoolean(MEDIA_LINKS_SYSTEM_PLAYER_KEY, true)
)

/** Read at call time, not from the atom: the shared-preference boot hydrates
 *  localStorage in this window without a `storage` event. */
export function mediaLinksSystemPlayerEnabled(): boolean {
  return typeof window === 'undefined' ? true : storedBoolean(MEDIA_LINKS_SYSTEM_PLAYER_KEY, true)
}

export function setMediaLinksSystemPlayer(enabled: boolean) {
  persistBoolean(MEDIA_LINKS_SYSTEM_PLAYER_KEY, enabled)
  $mediaLinksSystemPlayer.set(enabled)
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === MEDIA_LINKS_SYSTEM_PLAYER_KEY) {
      $mediaLinksSystemPlayer.set(storedBoolean(MEDIA_LINKS_SYSTEM_PLAYER_KEY, true))
    }
  })
}
