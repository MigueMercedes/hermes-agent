import { fileUrlToNativePath } from '@hermes/shared'

// Devbox patch (desktop-media-links-system-player): what a click on a labelled
// link to a LOCAL video/audio file hands to `openExternal` in local mode.
//
// Always the NATIVE path, never a `file://` URL: main (electron/external-open.ts)
// opens a bare path with openLocalPath → shell.openPath (the system player), but
// sends a `file:` URL to openFile, which only reveals it in the file manager.
// Null when the link names no native path (encoded separator, other scheme):
// the caller then keeps the upstream open route.
//
// Pure (no store, no window) so the main-process test can feed its result to
// openExternalUrl and prove where it lands.
const NATIVE_PATH_RE = /^(?:\/|~[\\/]|[a-z]:[\\/]|\\\\)/i

export function systemPlayerOpenTarget(path: string): null | string {
  const trimmed = path.trim()

  if (/^file:/i.test(trimmed)) {
    return fileUrlToNativePath(trimmed)
  }

  return NATIVE_PATH_RE.test(trimmed) ? trimmed : null
}
