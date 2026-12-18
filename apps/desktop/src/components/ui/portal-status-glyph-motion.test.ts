/**
 * Guard: the live status glyphs (sidebar rows, chat wait row) spin in discrete steps.
 *
 * Some chat is almost always working, so these glyphs run for hours. A linear turn changes the
 * window on every display frame: even composited, the desktop compositor then redraws the window
 * at the monitor rate (144-180 Hz). Stepped, it redraws ~10 times a second.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const CSS = readFileSync(join(__dirname, 'portal-status-glyph.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function declarations(selector: string): string[] {
  const out: string[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null

  while ((m = re.exec(CSS))) {
    if (m[1].split(',').some(s => s.trim() === selector)) {
      out.push(...m[2].split(';').map(d => d.trim()).filter(Boolean))
    }
  }

  return out
}

describe('PortalStatusGlyph motion CSS', () => {
  it.each(['.portal-indicator-spin', '.portal-indicator-orbit'])('%s runs in steps, never linear', selector => {
    const animations = declarations(selector).filter(d => /^animation\s*:/.test(d))

    expect(animations.length).toBeGreaterThan(0)

    for (const decl of animations) {
      if (/:\s*none\b/.test(decl)) {
        continue
      }

      expect(decl).toMatch(/\bsteps\(\d+\)/)
      expect(decl).not.toMatch(/\blinear\b/)
    }
  })
})
