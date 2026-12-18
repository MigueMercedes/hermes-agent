import './portal-status-glyph.css'

import { useMemo } from 'react'

import { cn } from '@/lib/utils'
import type { SessionDotState } from '@/store/session-dot-state'

export type PortalGlyphState = SessionDotState | 'done' | 'failed'

const SPIN_PERIOD_MS = 1200
const ORBIT_PERIOD_MS = 2200

function phaseDelay(periodMs: number): string {
  const now = typeof performance !== 'undefined' ? performance.now() : 0

  return `-${Math.floor(now % periodMs)}ms`
}

/** Portal redesign live status glyph (arc spinner, orbit ring, done, error, or dot).
 *  Shared by the Portal sidebar and the chat transcript wait row so both surfaces
 *  speak the same visual language. Decorative (`aria-hidden="true"`). */
export function PortalStatusGlyph({ state, className }: { state: PortalGlyphState; className?: string }) {
  const spinDelay = useMemo(() => phaseDelay(SPIN_PERIOD_MS), [])
  const orbitDelay = useMemo(() => phaseDelay(ORBIT_PERIOD_MS), [])

  // The spinning glyphs rotate an HTML box that holds the SVG, never the <svg> itself: Blink cannot
  // composite a transform animation on an SVG element (compositeFailed), so a spinning <svg> costs a
  // main-thread style + paint on every display frame (180 Hz on a fast monitor) for as long as any
  // chat is working. On the wrapper the rotation runs on the compositor.
  if (state === 'working' || state === 'stalled') {
    return (
      <span
        aria-hidden="true"
        className={cn('portal-indicator-glyph portal-indicator-spin', className)}
        data-glyph="spinner"
        style={{ animationDelay: spinDelay }}
      >
        <svg className="portal-indicator-art" viewBox="0 0 10 10">
          <circle cx="5" cy="5" fill="none" r="4" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.6" />
          <path d="M5 1a4 4 0 0 1 4 4" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" />
        </svg>
      </span>
    )
  }

  if (state === 'delegating' || state === 'background') {
    return (
      <span
        aria-hidden="true"
        className={cn('portal-indicator-glyph portal-indicator-orbit', className)}
        data-glyph="orbit"
        style={{ animationDelay: orbitDelay }}
      >
        <svg className="portal-indicator-art" viewBox="0 0 10 10">
          <circle
            cx="5"
            cy="5"
            fill="none"
            r="3.8"
            stroke="currentColor"
            strokeDasharray="1.6 2.4"
            strokeLinecap="round"
            strokeWidth="1.6"
          />
        </svg>
      </span>
    )
  }

  if (state === 'done') {
    return (
      <svg aria-hidden="true" className={cn('portal-indicator-glyph portal-indicator-done', className)} viewBox="0 0 10 10">
        <path
          d="M2 5.2l2 2 4-4.4"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      </svg>
    )
  }

  if (state === 'failed') {
    return (
      <svg aria-hidden="true" className={cn('portal-indicator-glyph portal-indicator-error', className)} viewBox="0 0 10 10">
        <path
          d="M2.5 2.5l5 5M7.5 2.5l-5 5"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.6"
        />
      </svg>
    )
  }

  if (state === 'needs-input') {
    return <span aria-hidden="true" className={cn('portal-indicator-dot portal-indicator-dot--attention', className)} data-glyph="dot" />
  }

  if (state === 'unread') {
    return <span aria-hidden="true" className={cn('portal-indicator-dot portal-indicator-dot--unread', className)} data-glyph="dot" />
  }

  return null
}
