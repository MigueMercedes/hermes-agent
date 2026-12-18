/**
 * Guard: `:has()` outside the subject compound must end in a class/id subject.
 *
 * A selector such as `A:has(B) S` makes Blink invalidate, on EVERY DOM
 * insertion or removal anywhere in the document, every element that falls in
 * the rule bucket of the subject `S` — even when nothing matches `A`. With a
 * universal subject (`*`, `> *`, `:not(.x)`, Tailwind `group-has-[…]`) that is
 * the whole document; with `[data-slot="x"]` every element carrying a
 * `data-slot` attribute (attribute buckets go by name); with a bare tag every
 * element of that tag. In the desktop renderer that turned one `<span>`
 * insert into a 70-100 ms style recalculation. A class or id subject keeps it
 * to a handful of elements.
 *
 * Fix an offender by keying the subject with a class (add a stable class to
 * the element, attribute and class have equal specificity). The class must sit
 * in the compound itself (`div.x`): wrapped in `:where()` next to a tag or an
 * attribute (`div:where(.x)`) Blink still keys the invalidation by the tag.
 * Or move the
 * `:has()` into the subject compound and passing the state down through an
 * inherited custom property. Never `@container style()` (the webapp also runs
 * in Firefox).
 *
 * Only `:has()` in a NON-subject compound is checked: `A:has(B)` alone (the
 * subject carries the `:has()`) is cheap.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { describe, expect, it } from 'vitest'

const SRC = join(__dirname)

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)

    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') {
        walk(p, out)
      }
    } else {
      out.push(p)
    }
  }

  return out
}

/** Split `s` at top-level occurrences of any char in `seps` (outside (), [], quotes). */
function splitTop(s: string, seps: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''

  for (let i = 0; i < s.length; i++) {
    const c = s[i]

    if (quote) {
      cur += c

      if (c === '\\') {
        cur += s[++i] ?? ''
      } else if (c === quote) {
        quote = ''
      }

      continue
    }

    if (c === '"' || c === "'") {
      quote = c
    } else if (c === '(' || c === '[') {
      depth++
    } else if (c === ')' || c === ']') {
      depth--
    } else if (c === '\\') {
      cur += c + (s[++i] ?? '')

      continue
    }

    if (depth === 0 && seps.includes(c)) {
      parts.push(cur)
      cur = ''

      continue
    }

    cur += c
  }

  parts.push(cur)

  return parts
}

/** Compounds of one complex selector (combinators dropped). */
function compounds(complex: string): string[] {
  const normalized = complex.replace(/\s*([>+~])\s*/g, ' $1 ').trim()

  return splitTop(normalized, ' \n\t')
    .map(p => p.trim())
    .filter(p => p && !['>', '+', '~'].includes(p))
}

/** Top-level text of a compound (functional pseudo arguments removed). */
function topLevel(compound: string): string {
  let depth = 0
  let out = ''

  for (let i = 0; i < compound.length; i++) {
    const c = compound[i]

    if (c === '\\') {
      if (depth === 0) {
        out += c + (compound[i + 1] ?? '')
      }

      i++

      continue
    }

    if (c === '(' || c === '[') {
      depth++
    }

    if (depth === 0) {
      out += c
    }

    if (c === ')' || c === ']') {
      depth--
    }
  }

  return out
}

/** Arguments of :is() / :where() / :not() in a compound (not :has(): nested :has is invalid). */
function pseudoArgs(compound: string): string[] {
  const args: string[] = []
  const re = /:(is|where|not|matches)\(/g
  let m: RegExpExecArray | null

  while ((m = re.exec(compound))) {
    let depth = 1
    let j = m.index + m[0].length
    const start = j

    for (; j < compound.length && depth; j++) {
      if (compound[j] === '(') {
        depth++
      } else if (compound[j] === ')') {
        depth--
      }
    }

    args.push(compound.slice(start, j - 1))
    re.lastIndex = j
  }

  return args
}

/** :is() / :where() arguments at the top level of a compound (not inside :not() etc.). */
function topLevelIsArgs(compound: string): string[] {
  const lists: string[] = []
  let depth = 0

  for (let i = 0; i < compound.length; i++) {
    const c = compound[i]

    if (c === '\\') {
      i++

      continue
    }

    if (depth === 0) {
      const m = /^:(is|where)\(/.exec(compound.slice(i))

      if (m) {
        let d = 1
        let j = i + m[0].length
        const start = j

        for (; j < compound.length && d; j++) {
          if (compound[j] === '(') {
            d++
          } else if (compound[j] === ')') {
            d--
          }
        }

        lists.push(compound.slice(start, j - 1))
        i = j - 1

        continue
      }
    }

    if (c === '(' || c === '[') {
      depth++
    } else if (c === ')' || c === ']') {
      depth--
    }
  }

  return lists
}

/** A subject compound is keyed by a top-level class/id, or by an :is()/:where() whose every argument ends keyed. */
function keyed(compound: string): boolean {
  const top = topLevel(compound)

  if (/(^|[^\\])[.#][-_a-zA-Z\\]/.test(top)) {
    return true
  }

  // A class inside :is()/:where() keys the subject only when nothing else does: next to a type or
  // attribute selector (`div:where(.x)`, `[aria-selected]:where(.x)`) Blink keys the invalidation
  // by the tag/attribute and the class does not help (measured).
  if (/^[-_a-zA-Z*\\|]/.test(top) || /(^|[^\\])\[/.test(compound.replace(/:[-a-z]+\((?:[^()]|\([^()]*\))*\)/g, ''))) {
    return false
  }

  return topLevelIsArgs(compound).some(list =>
    splitTop(list, ',').every(arg => {
      const parts = compounds(arg.trim())

      return parts.length > 0 && keyed(parts[parts.length - 1])
    })
  )
}

/** Offending complex selectors (as text) found in a selector list. */
export function offenders(selectorList: string): string[] {
  const bad: string[] = []

  for (const raw of splitTop(selectorList, ',')) {
    const complex = raw.trim()

    if (!complex) {
      continue
    }

    const parts = compounds(complex)
    const subject = parts[parts.length - 1] ?? ''
    const hasOutside = parts.slice(0, -1).some(p => p.includes(':has('))

    if (hasOutside && !keyed(subject)) {
      bad.push(complex)
    }

    for (const p of parts) {
      for (const arg of pseudoArgs(p)) {
        if (arg.includes(':has(')) {
          bad.push(...offenders(arg))
        }
      }
    }
  }

  return bad
}

/** Every style rule of a stylesheet with nesting resolved: [line, selector list]. */
export function styleRules(css: string): [number, string][] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
  const rules: [number, string][] = []
  const stack: (string[] | null)[] = [] // selector list per open block; null = at-rule / declaration block keeps parent
  let prelude = ''
  let preludeStart = 0
  let quote = ''

  const parentOf = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]) {
        return stack[i]
      }
    }

    return null
  }

  for (let i = 0; i < text.length; i++) {
    const c = text[i]

    if (quote) {
      prelude += c

      if (c === '\\') {
        prelude += text[++i] ?? ''
      } else if (c === quote) {
        quote = ''
      }

      continue
    }

    if (c === '"' || c === "'") {
      quote = c
      prelude += c

      continue
    }

    if (c === '{') {
      const sel = prelude.trim()

      if (sel.startsWith('@') || !sel || /^(from|to|\d+%)(\s*,\s*(from|to|\d+%))*$/.test(sel)) {
        stack.push(null)
      } else {
        const parent = parentOf()
        const own = splitTop(sel, ',').map(s => s.trim())

        const resolved = parent
          ? parent.flatMap(p => own.map(s => (s.includes('&') ? s.replaceAll('&', p) : `${p} ${s}`)))
          : own

        stack.push(resolved)
        const lead = prelude.length - prelude.trimStart().length
        const line = text.slice(0, preludeStart + lead).split('\n').length
        rules.push([line, resolved.join(', ')])
      }

      prelude = ''
      preludeStart = i + 1

      continue
    }

    if (c === '}') {
      stack.pop()
      prelude = ''
      preludeStart = i + 1

      continue
    }

    if (c === ';') {
      prelude = ''
      preludeStart = i + 1

      continue
    }

    prelude += c
  }

  return rules
}

/** Tailwind variants that compile to `:has()` outside the subject (`group-has-*`, `peer-has-*`). */
const TAILWIND_HAS = /\b(group|peer)-has-[[\w]/

describe(':has() selector subjects', () => {
  const files = walk(SRC)

  it('every :has() outside the subject compound ends in a class/id subject (CSS)', () => {
    const found: string[] = []

    for (const f of files.filter(p => p.endsWith('.css'))) {
      for (const [line, sel] of styleRules(readFileSync(f, 'utf8'))) {
        for (const bad of offenders(sel)) {
          found.push(`${relative(SRC, f)}:${line}  ${bad.replace(/\s+/g, ' ')}`)
        }
      }
    }

    expect(found, 'key the subject with a class (see the comment at the top of this test)').toEqual([])
  })

  it('no Tailwind group-has-*/peer-has-* variants (they compile to a universal :has() subject)', () => {
    const found: string[] = []

    for (const f of files.filter(p => /\.tsx?$/.test(p) && !p.endsWith('.test.ts') && !p.endsWith('.test.tsx'))) {
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((l, i) => {
          if (TAILWIND_HAS.test(l)) {
            found.push(`${relative(SRC, f)}:${i + 1}`)
          }
        })
    }

    expect(found, 'use a plain CSS rule with a class subject instead').toEqual([])
  })

  it('the analyzer flags the costly shapes and passes the cheap ones', () => {
    expect(offenders('.a:has(.b) *')).toHaveLength(1)
    expect(offenders('.a:has(.b) > :not(.c)')).toHaveLength(1)
    expect(offenders('.a:has(.b) [data-slot="x"]')).toHaveLength(1)
    expect(offenders('.a:is(:hover, :has(+ .r)) .b > *')).toHaveLength(1)
    expect(offenders('.u:is(:where(.group\\/g):has(:focus-visible) *)')).toHaveLength(1)
    expect(offenders('.a:not(:has(.b)) span:first-child')).toHaveLength(1)
    expect(offenders('.a:has(.b) .c')).toEqual([])
    expect(offenders('.a:has(.b) [data-slot="x"].c')).toEqual([])
    expect(offenders('[data-x]:has(.b)')).toEqual([])
    expect(offenders('.a:is(:hover, :has(:focus-visible)) > .row::before')).toEqual([])
    expect(offenders('.a :is(.b, .c)')).toEqual([])
    expect(offenders('.a:has(.b) :is(.c, .d > .e)')).toEqual([])
    expect(offenders('.a:has(.b) > div.c')).toEqual([])
    expect(offenders('.a:has(.b) > div:where(.c)')).toHaveLength(1)
    expect(offenders('.a:has(.b) > :where(.c)[aria-selected]')).toHaveLength(1)
    expect(offenders('.a:has(.b) > span:where(.c):first-child')).toHaveLength(1)
    expect(offenders('.a:has(.b) :is(.c, [data-slot="x"])')).toHaveLength(1)
    expect(offenders('.a:has(.b) :not(.c)')).toHaveLength(1)
    expect(styleRules('.p:has(.x) { & .c { color: red } > div { color: red } }').map(r => r[1])).toEqual([
      '.p:has(.x)',
      '.p:has(.x) .c',
      '.p:has(.x) > div'
    ])
  })
})
