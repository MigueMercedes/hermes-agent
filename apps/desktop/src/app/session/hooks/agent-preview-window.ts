import { navigatePopoutBrowser } from '@/app/chat/right-rail/preview-popout-bridge'
import { agentPreviewsPopOutEnabled } from '@/store/agent-preview-popout'
import {
  $poppedBrowserTabIds,
  commitBrowserTabLocation,
  popOutBrowserTab,
  previewTabIdsVisibleTo,
  type PreviewTarget
} from '@/store/preview'
import type { PreviewOwner } from '@/store/preview-ownership'
import { canOpenBrowserWindow, openBrowserInNewWindow } from '@/store/windows'

interface AgentPreviewWindowOptions {
  /** Whose tabs the open may reuse: the session that ran the tool. */
  owner: PreviewOwner
  /** The open came from the chat the user is in (the focused/primary
   *  session), not from a background tile. Only then may a window be raised
   *  or spawned over what the user is doing. */
  fromActiveChat: boolean
  /** Adds the target's tab without fronting it or opening the side panel,
   *  and returns its id (it is popped out right after). */
  openTab: () => string
}

/** A Browser pop-out window already showing one of `owner`'s tabs. */
function poppedBrowserTabFor(owner: PreviewOwner): string | undefined {
  const popped = $poppedBrowserTabIds.get()

  if (popped.size === 0) {
    return undefined
  }

  const visible = new Set(previewTabIdsVisibleTo(owner))

  return [...popped].reverse().find(id => visible.has(id))
}

/**
 * «Open agent previews in a separate window»: route an agent's desktop_preview
 * open of a web page to a popped-out Browser window instead of the side pane.
 * Returns false when the caller should dock it as before: the setting is off,
 * the target is a file (pop-out shows web pages only), or this shell cannot
 * open Browser windows.
 */
export function openAgentPreviewInWindow(target: PreviewTarget, options: AgentPreviewWindowOptions): boolean {
  if (!agentPreviewsPopOutEnabled() || target.kind !== 'url' || !canOpenBrowserWindow()) {
    return false
  }

  // Reuse the window this session already has instead of one window per open.
  const reuse = poppedBrowserTabFor(options.owner)

  if (reuse) {
    if (!navigatePopoutBrowser(reuse, target.url, target.label)) {
      return false
    }

    // Keep this window's copy in step, so a dock-back shows the same page.
    commitBrowserTabLocation(reuse, target.url, target.label)

    if (options.fromActiveChat) {
      // The shell focuses the existing window for this tab rather than opening one.
      void openBrowserInNewWindow(reuse)
    }

    return true
  }

  // A background tile's agent never spawns a window over the user's work.
  if (!options.fromActiveChat) {
    return false
  }

  popOutBrowserTab(options.openTab())

  return true
}
