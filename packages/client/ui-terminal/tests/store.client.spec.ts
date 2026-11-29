/** 终端页状态的连接、标题与分组动作。 */
import { describe, expect, it } from 'vitest'
import { createTerminalStore } from '../src/client/terminal-store.ts'

const SESSION = 'session-1' as never

function store() {
  return createTerminalStore().create()
}

describe('terminal store', () => {
  it('binds a session and names the first pane after the host', () => {
    const instance = store()
    instance.actions.bindSession('local', SESSION, '本地终端')
    instance.actions.enter('local')
    instance.actions.openPane('local')

    expect(instance.getSnapshot().connection).toBe('local')
    expect(instance.getSnapshot().sessions.local).toBe(SESSION)
    expect(instance.getSnapshot().views.local?.panes).toHaveLength(1)
    expect(instance.getSnapshot().views.local?.panes[0]).toMatchObject({ title: '本地终端' })
  })

  it('splits new panes from the active pane and numbers them', () => {
    const instance = store()
    instance.actions.bindSession('local', SESSION, '本地终端')
    instance.actions.openPane('local')
    instance.actions.openPane('local', { orientation: 'column' })
    const view = instance.getSnapshot().views.local

    expect(view?.panes.map(pane => pane.title)).toEqual(['本地终端', '本地终端 2'])
    expect(view?.layout?.kind).toBe('split')
    expect(view?.activePaneId).toBe(view?.panes[1]?.id)
  })

  it('closes the active pane and moves focus to the remaining one', () => {
    const instance = store()
    instance.actions.bindSession('local', SESSION, '本地终端')
    instance.actions.openPane('local')
    instance.actions.openPane('local')
    const first = instance.getSnapshot().views.local?.panes[0]
    instance.actions.activatePane('local', first?.id ?? '')
    instance.actions.closePane('local', first?.id ?? '')

    const view = instance.getSnapshot().views.local
    expect(view?.panes).toHaveLength(1)
    expect(view?.activePaneId).toBe(view?.panes[0]?.id)
    expect(view?.layout).toMatchObject({ kind: 'pane' })
  })

  it('ignores unknown panes and keeps ratios per connection', () => {
    const instance = store()
    instance.actions.bindSession('local', SESSION, '本地终端')
    instance.actions.openPane('local')
    instance.actions.openPane('local')
    instance.actions.activatePane('local', 'missing')
    instance.actions.closePane('local', 'missing')
    instance.actions.setRatio('local', [], 0.3)

    expect(instance.getSnapshot().views.local?.panes).toHaveLength(2)
    expect(instance.getSnapshot().views.local?.layout).toMatchObject({ ratio: 0.3 })
    expect(instance.getSnapshot().views.other).toBeUndefined()
  })
})
