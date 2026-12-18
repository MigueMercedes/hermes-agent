import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { PortalStatusGlyph } from './portal-status-glyph'

afterEach(cleanup)

describe('PortalStatusGlyph motion', () => {
  // Blink cannot composite a transform animation on an SVG element: a spinning <svg> repaints the
  // renderer on every display frame while any chat works. The rotation must sit on an HTML box.
  it.each([
    ['working', 'spinner', 'portal-indicator-spin'],
    ['stalled', 'spinner', 'portal-indicator-spin'],
    ['delegating', 'orbit', 'portal-indicator-orbit'],
    ['background', 'orbit', 'portal-indicator-orbit']
  ] as const)('rotates an HTML box, not the SVG, for %s', (state, glyph, motion) => {
    const { container } = render(<PortalStatusGlyph className="extra" state={state} />)
    const animated = container.querySelector(`.${motion}`)

    expect(animated).toBeInstanceOf(HTMLElement)
    expect(animated).not.toBeInstanceOf(SVGElement)
    expect(animated?.getAttribute('data-glyph')).toBe(glyph)
    expect(animated?.getAttribute('aria-hidden')).toBe('true')
    expect(animated?.classList.contains('portal-indicator-glyph')).toBe(true)
    expect(animated?.classList.contains('extra')).toBe(true)
    expect((animated as HTMLElement).style.animationDelay).toMatch(/^-\d+ms$/)
    expect(animated?.querySelector('svg.portal-indicator-art')).not.toBeNull()
    expect(container.querySelectorAll('svg.portal-indicator-spin, svg.portal-indicator-orbit')).toHaveLength(0)
  })
})
