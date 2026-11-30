/** 终端页状态：主机绑定、跨主机分屏、关闭与聚焦。 */
import { describe, expect, it } from 'vitest'
import { createTerminalStore } from '../src/client/terminal-store.ts'
import { paneIdsOf } from '../src/client/terminal-layout.ts'

const A = 'session-a' as never
const B = 'session-b' as never

describe('terminal store', () => {
  it('binds a session and names the first pane of a host after it', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')

    const snapshot = instance.getSnapshot()
    expect(snapshot.connection).toBe('local')
    expect(snapshot.sessions.local).toBe(A)
    expect(snapshot.view.panes).toHaveLength(1)
    expect(snapshot.view.panes[0]).toMatchObject({ title: '本地终端', host: 'local' })
  })

  it('focuses the existing pane instead of opening another one', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    instance.actions.enter('local')
    expect(instance.getSnapshot().view.panes).toHaveLength(1)
  })

  it('splits panes of two hosts side by side and follows the focused host', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    const first = instance.getSnapshot().view.panes[0]
    instance.actions.bindSession('ssh:api', B, 'root@10.0.0.8')
    instance.actions.openPane('ssh:api', { from: first?.id ?? '', orientation: 'row' })

    const snapshot = instance.getSnapshot()
    expect(snapshot.view.panes.map(pane => pane.host)).toEqual(['local', 'ssh:api'])
    expect(snapshot.view.panes[1]?.title).toBe('root@10.0.0.8')
    expect(snapshot.view.activePaneId).toBe(snapshot.view.panes[1]?.id)
    expect(snapshot.connection).toBe('ssh:api')
  })

  it('numbers the later panes of the same host and inserts before on left/top drops', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    const first = instance.getSnapshot().view.panes[0]
    instance.actions.openPane('local', { from: first?.id ?? '', orientation: 'column', placement: 'before' })

    const view = instance.getSnapshot().view
    expect(view.panes.map(pane => pane.title)).toEqual(['本地终端', '本地终端 2'])
    expect(view.layout?.kind).toBe('split')
    expect((view.layout as { children: { paneId: string }[] }).children[0]?.paneId).toBe(view.panes[1]?.id)
  })

  it('closes the active pane and hands focus back to the other host', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    const first = instance.getSnapshot().view.panes[0]
    instance.actions.bindSession('ssh:api', B, 'root@10.0.0.8')
    instance.actions.openPane('ssh:api', { from: first?.id ?? '', orientation: 'row' })

    const second = instance.getSnapshot().view.panes[1]
    instance.actions.closePane(second?.id ?? '')
    const snapshot = instance.getSnapshot()
    expect(snapshot.view.panes).toHaveLength(1)
    expect(snapshot.view.activePaneId).toBe(first?.id)
    expect(snapshot.connection).toBe('local')
    expect(snapshot.view.layout).toMatchObject({ kind: 'pane' })
  })

  it('returns to the welcome page once the last pane closes', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    const only = instance.getSnapshot().view.panes[0]
    instance.actions.closePane(only?.id ?? '')

    const snapshot = instance.getSnapshot()
    expect(snapshot.view.panes).toEqual([])
    expect(snapshot.connection).toBeNull()
    expect(snapshot.sessions.local).toBe(A)
  })

  it('swaps two panes so the tab order follows the layout', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    instance.actions.openPane('local')
    const [first, second] = instance.getSnapshot().view.panes
    instance.actions.swapPanes(first?.id ?? '', second?.id ?? '')

    const view = instance.getSnapshot().view
    expect(paneIdsOf(view.layout)).toEqual([second?.id, first?.id])
    expect(view.panes.map(pane => pane.id)).toEqual([first?.id, second?.id])
  })

  it('ignores unknown panes, keeps ratios and preserves panes when leaving', () => {
    const instance = createTerminalStore().create()
    instance.actions.bindSession('local', A, '本地终端')
    instance.actions.enter('local')
    instance.actions.openPane('local')
    instance.actions.activatePane('missing')
    instance.actions.closePane('missing')
    instance.actions.setRatio([], 0.3)
    instance.actions.leave()

    const snapshot = instance.getSnapshot()
    expect(snapshot.view.panes).toHaveLength(2)
    expect(snapshot.view.layout).toMatchObject({ ratio: 0.3 })
    expect(snapshot.connection).toBeNull()
    expect(snapshot.view.activePaneId).toBe(snapshot.view.panes[1]?.id)
  })
})
