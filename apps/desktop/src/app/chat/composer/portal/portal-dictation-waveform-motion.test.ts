/**
 * Guard: the dictation waveform bars must not transition.
 *
 * DictationWaveform shifts all 76 bars every 120 ms (the mic pill's PortalMicWaveform, 22 bars at
 * 12 fps), so every bar changes on every step. Any
 * transition at least that long (it was `height 260ms`) keeps every bar mid-transition for the
 * whole take: a style + layout + paint on every display frame, ~100 % renderer CPU while
 * dictating on a 180 Hz monitor (and the compositor of the desktop follows). Without it the bars
 * repaint once per step.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const CSS = readFileSync(join(__dirname, '../../../redesign/portal-composer.css'), 'utf8')

function ruleBodies(selectorTail: string): string[] {
  const bodies: string[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null

  while ((m = re.exec(CSS))) {
    const selectors = m[1].split(',').map(s => s.replace(/\/\*[\s\S]*?\*\//g, '').trim())

    if (selectors.some(s => s.endsWith(selectorTail))) {
      bodies.push(m[2].replace(/\/\*[\s\S]*?\*\//g, ''))
    }
  }

  return bodies
}

describe('dictation waveform motion', () => {
  const BAR_SELECTORS = ['.portal-dictation-wave-bar', '.portal-mic-wave-bar']

  it.each(BAR_SELECTORS)('finds the %s rule', selector => {
    expect(ruleBodies(selector).length).toBeGreaterThan(0)
  })

  it.each(BAR_SELECTORS)('never transitions %s (only `transition: none` is allowed)', selector => {
    for (const body of ruleBodies(selector)) {
      for (const decl of body.split(';')) {
        const [prop, value = ''] = decl.split(':').map(s => s.trim())

        if (prop?.startsWith('transition')) {
          expect(value).toBe('none')
        }
      }
    }
  })
})
