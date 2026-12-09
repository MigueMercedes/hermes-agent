import { type RefObject, useEffect, useRef, useState } from 'react'

/** A grown row only collapses when the text is comfortably narrower than the 1-row track: without
 *  this margin a draft sitting exactly at the track's edge flips 1-row ⇄ 2-row every frame. */
const COLLAPSE_HYSTERESIS_PX = 24

/** Midpoint between one and two wrapped lines of content, measured inside vertical padding. */
const WRAP_LINE_FACTOR = 1.5
/** Sub-pixel / DPI rounding headroom above the editor's CSS min-height floor. */
const MIN_HEIGHT_HEADROOM_PX = 2

/** Scroll height above which the editor holds wrapped lines rather than a single-row floor. */
function wrapThresholdPx(style: CSSStyleDeclaration, lineHeight: number): number {
  const paddingY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
  const borderY = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
  const minHeight = parseFloat(style.minHeight) || 0
  const minScrollHeight =
    style.boxSizing === 'content-box' ? minHeight + paddingY : Math.max(0, minHeight - borderY)

  return Math.max(
    paddingY + lineHeight * WRAP_LINE_FACTOR,
    minScrollHeight > 0 ? minScrollHeight + MIN_HEIGHT_HEADROOM_PX : 0
  )
}

/** The editor's track width with any classic scrollbar added back: a long paste that overflows the
 *  capped editor shows a scrollbar and narrows `clientWidth` on the same frame it starts to wrap,
 *  but the track itself did not narrow, so latching that width would keep the row from collapsing. */
function trackWidth(editor: HTMLElement, style: CSSStyleDeclaration): number {
  const borderX = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0)
  const scrollbar = Math.max(0, editor.offsetWidth - editor.clientWidth - borderX)

  return editor.clientWidth + scrollbar
}

let measureContext: CanvasRenderingContext2D | null | undefined

/** A 2D context for text metrics, or null where canvas is unavailable (jsdom, a locked-down webview). */
function textMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext === undefined) {
    try {
      measureContext = document.createElement('canvas').getContext('2d')
    } catch {
      measureContext = null
    }
  }

  return measureContext ?? null
}

/** The editor's single-line width for a string, measured with its own type styles.
 *
 *  Canvas metrics first: they touch no DOM, so they cost no layout. A probe element appended to
 *  `<body>` forces a synchronous style + layout pass of the whole document on every call, and this
 *  runs per keystroke while the row is grown: tens of milliseconds a key beside a long transcript.
 *  The probe stays as the fallback, and for tabs, whose `white-space: pre` stops canvas has no
 *  notion of. */
function unwrappedWidth(editor: HTMLElement, text: string, style: CSSStyleDeclaration): number {
  if (!text) {
    return 0
  }

  const context = text.includes('\t') ? null : textMeasureContext()

  if (context) {
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`

    if ('letterSpacing' in context) {
      context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
    }

    return context.measureText(text).width
  }

  const probe = document.createElement('span')

  probe.textContent = text
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.whiteSpace = 'pre'
  probe.style.pointerEvents = 'none'
  probe.style.fontFamily = style.fontFamily
  probe.style.fontSize = style.fontSize
  probe.style.fontStyle = style.fontStyle
  probe.style.fontWeight = style.fontWeight
  probe.style.letterSpacing = style.letterSpacing
  probe.style.lineHeight = style.lineHeight

  document.body.appendChild(probe)

  const width = probe.getBoundingClientRect().width

  probe.remove()

  return width
}

/**
 * Whether the composer has left its single 50px row.
 *
 * The 1-row layout gives the editor a narrow track; expanding it to full width can make the SAME
 * text fit on one line, so an observer-driven collapse would immediately re-wrap and oscillate.
 * The fix is to remember the 1-row width before expanding and only collapse when the draft is
 * empty or its unwrapped single-line width fits inside that latched width (minus hysteresis).
 * Attachments force the grown layout because their strip sits above the action row.
 */
export function usePortalComposerGrown(editorRef: RefObject<HTMLDivElement | null>, attachmentCount: number): boolean {
  const [grown, setGrown] = useState(false)
  // The measurement callback outlives a render; the ref is the current mode, written only here
  // (never mirrored from state in an effect).
  const grownRef = useRef(false)
  // Width of the editor while the row is still in its 1-row track.
  const singleRowWidthRef = useRef(0)

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- local, non-atom bookkeeping (grown-row latch)
  useEffect(() => {
    const editor = editorRef.current

    if (!editor) {
      return
    }

    const applyGrown = (next: boolean) => {
      if (grownRef.current === next) {
        return
      }

      grownRef.current = next
      setGrown(next)
    }

    const measure = () => {
      if (attachmentCount > 0) {
        applyGrown(true)

        return
      }

      const style = getComputedStyle(editor)
      const lineHeight = parseFloat(style.lineHeight) || 0
      const text = editor.textContent ?? ''

      if (!grownRef.current) {
        const width = trackWidth(editor, style)

        if (width > 0) {
          singleRowWidthRef.current = width
        }

        if (!text.trim()) {
          return
        }

        if (lineHeight > 0 && editor.scrollHeight > wrapThresholdPx(style, lineHeight)) {
          applyGrown(true)
        }

        return
      }

      if (!text.trim()) {
        applyGrown(false)

        return
      }

      const latched = singleRowWidthRef.current

      if (latched <= 0 || text.includes('\n')) {
        return
      }

      // Text that wraps in the grown row, which is at least as wide as the 1-row track, cannot fit
      // that track on one line: the answer is known without measuring the string. This is the
      // long-draft case, where measuring would otherwise run on every keystroke.
      if (
        lineHeight > 0 &&
        editor.scrollHeight > wrapThresholdPx(style, lineHeight) &&
        trackWidth(editor, style) >= latched
      ) {
        return
      }

      if (unwrappedWidth(editor, text, style) <= latched - COLLAPSE_HYSTERESIS_PX) {
        applyGrown(false)
      }
    }

    measure()

    // A keystroke reports twice: its `input` event, then the mutation record of the same edit.
    // The second report has nothing new to measure.
    let inputText: string | null = null

    const measureInput = () => {
      inputText = editor.textContent ?? ''
      measure()
    }

    const measureMutation = () => {
      const alreadyMeasured = inputText !== null && inputText === (editor.textContent ?? '')

      inputText = null

      if (!alreadyMeasured) {
        measure()
      }
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    // Programmatic draft writes (a queued edit, a restored draft, clearing) do not always emit an
    // input event; watch the text nodes so the row still collapses.
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measureMutation)

    observer?.observe(editor)
    mutations?.observe(editor, { characterData: true, childList: true, subtree: true })
    editor.addEventListener('input', measureInput)

    return () => {
      observer?.disconnect()
      mutations?.disconnect()
      editor.removeEventListener('input', measureInput)
    }
  }, [attachmentCount, editorRef])

  return grown
}
