import { atom } from 'nanostores'

import { persistBoolean, storedBoolean } from '@/lib/storage'

/** «Open agent previews in a separate window»: a page an agent opens with
 *  desktop_preview lands in a popped-out Browser window instead of the side
 *  pane. Machine-level UI preference (shared through ui-preferences.json, see
 *  `lib/ui-preferences/keys.ts`); off by default. */
export const AGENT_PREVIEW_POPOUT_KEY = 'hermes.desktop.agentPreviewsPopOut'

export const $agentPreviewsPopOut = atom<boolean>(storedBoolean(AGENT_PREVIEW_POPOUT_KEY, false))

/** Read at call time, not from the atom: the shared-preference boot hydrates
 *  localStorage in this window without a `storage` event. */
export function agentPreviewsPopOutEnabled(): boolean {
  return storedBoolean(AGENT_PREVIEW_POPOUT_KEY, false)
}

export function setAgentPreviewsPopOut(enabled: boolean) {
  persistBoolean(AGENT_PREVIEW_POPOUT_KEY, enabled)
  $agentPreviewsPopOut.set(enabled)
}

// Follow a change made in another window (the preference sync announces it
// with a `storage` event).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === AGENT_PREVIEW_POPOUT_KEY) {
      $agentPreviewsPopOut.set(storedBoolean(AGENT_PREVIEW_POPOUT_KEY, false))
    }
  })
}
