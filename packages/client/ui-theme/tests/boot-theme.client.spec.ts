// @vitest-environment jsdom
/** 宿主首屏引导：选择解析与脚本注入。 */
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootThemeOf, injectBootTheme } from '../src/boot-theme.ts'
import type { ThemeSettings } from '../src/theme-settings.ts'

const DARK_ATTRIBUTE = 'data-ds-dark-theme'

/** 一套内置主题的设置分节。 */
const PRESET: ThemeSettings = { preference: 'joi-flowers' }

function mockSystemDark(matches: boolean): void {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches }) as MediaQueryList))
}

function executeBootstrap(
  settings?: ThemeSettings,
  html = '<html><body><div id="root"></div><script type="module"></script></body></html>',
): string {
  const injected = injectBootTheme(html, settings)
  const source = /<script>([\s\S]*?)<\/script>/.exec(injected)?.[1]
  if (source === undefined) throw new Error('theme bootstrap script missing')
  runInNewContext(source, { document, matchMedia: globalThis.matchMedia })
  return injected
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.style.removeProperty('color-scheme')
  document.body.removeAttribute(DARK_ATTRIBUTE)
  document.body.style.removeProperty('background-color')
})

describe('theme boot index transform', () => {
  it('runs immediately inside the body before the shell mount', () => {
    mockSystemDark(false)
    const html = executeBootstrap(
      { preference: 'dark' },
      '<html><body class="app"><div id="root"></div></body></html>',
    )
    expect(html.indexOf('<script>')).toBeGreaterThan(html.indexOf('<body class="app">'))
    expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('<div id="root">'))
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(true)
  })

  it('lets durable light override a dark OS and clears stale dark state', () => {
    document.body.setAttribute(DARK_ATTRIBUTE, '')
    mockSystemDark(true)
    executeBootstrap({ preference: 'light' })
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it.each([
    [true, 'dark', true],
    [false, 'light', false],
  ] as const)('resolves system=%s to %s', (matches, colorScheme, dark) => {
    mockSystemDark(matches)
    executeBootstrap({ preference: 'system' })
    expect(document.documentElement.style.colorScheme).toBe(colorScheme)
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(dark)
  })

  it('paints the built-in theme canvas that matches the system scheme', () => {
    mockSystemDark(true)
    executeBootstrap(PRESET)
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.body.style.backgroundColor).not.toBe('')
    mockSystemDark(false)
    executeBootstrap({ preference: 'go-paper' })
    expect(document.body.style.backgroundColor).toBe('rgb(226, 225, 221)')
  })

  it('resolves the scheme of a preset and falls back for unknown ids', () => {
    const boot = bootThemeOf('joi-flowers')
    expect(boot.scheme).toBe('auto')
    expect(boot.light).toBe('#FFFAF2')
    expect(bootThemeOf('nope')).toEqual({ scheme: 'system', light: undefined, dark: undefined })
    expect(bootThemeOf('system')).toEqual({ scheme: 'system', light: undefined, dark: undefined })
  })

  it('defaults to system and falls back to light when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined)
    executeBootstrap()
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it('appends the script to a body-less fragment', () => {
    const html = injectBootTheme('<main>loading</main>', { preference: 'dark' })
    expect(html.startsWith('<main>loading</main><script>')).toBe(true)
  })

  it('escapes values that would close the inline script', () => {
    const html = injectBootTheme('<body></body>', { preference: 'go-paper' })
    expect(html).toContain('<script>')
    expect(html.match(/<script>/g)).toHaveLength(1)
  })
})
