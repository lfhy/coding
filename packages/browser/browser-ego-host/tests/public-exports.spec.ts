import { SETTINGS_BROWSER_SESSION, trusted } from 'coding-browser-ego-host'
import { describe, expect, it } from 'vitest'

describe('browser ego host public seam', () => {
  it('exports the shared channel-login boundary from the package root', () => {
    expect(SETTINGS_BROWSER_SESSION).toBe('settings-channel-login')
    expect(trusted).toEqual(expect.any(Function))
  })
})
