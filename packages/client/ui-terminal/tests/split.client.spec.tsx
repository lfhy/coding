// @vitest-environment jsdom
/** 分屏分隔条的指针拖动与键盘调整。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TerminalSplit } from '../src/client/TerminalSplit.tsx'
import type { TerminalLayoutNode } from '../src/client/terminal-layout.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const LAYOUT: TerminalLayoutNode = {
  kind: 'split', orientation: 'row', ratio: 0.5,
  children: [{ kind: 'pane', paneId: 'a' }, { kind: 'pane', paneId: 'b' }],
}

describe('terminal split', () => {
  it('renders both panes and the divider between them', () => {
    render(<TerminalSplit node={LAYOUT} path={[]} label="拖动调整终端大小"
      renderPane={paneId => <div key={paneId}>分组 {paneId}</div>} onRatio={() => {}} />)

    expect(screen.getByText('分组 a')).toBeTruthy()
    expect(screen.getByText('分组 b')).toBeTruthy()
    expect(screen.getByRole('separator', { name: '拖动调整终端大小' }).getAttribute('aria-valuenow')).toBe('50')
  })

  it('reports the ratio measured from the container while dragging', () => {
    const onRatio = vi.fn()
    render(<TerminalSplit node={LAYOUT} path={[1]} label="分隔条"
      renderPane={paneId => <div key={paneId}>分组 {paneId}</div>} onRatio={onRatio} />)

    const split = screen.getByRole('separator', { name: '分隔条' }).parentElement
    if (split === null) throw new Error('missing split container')
    vi.spyOn(split, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 0, width: 400, height: 200, right: 500, bottom: 200, x: 100, y: 0, toJSON: () => ({}),
    })
    fireEvent.pointerDown(screen.getByRole('separator', { name: '分隔条' }), { clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 300 })
    fireEvent.pointerUp(window)

    expect(onRatio).toHaveBeenCalledWith([1], 0.5)
  })

  it('adjusts the ratio with the arrow keys', () => {
    const onRatio = vi.fn()
    render(<TerminalSplit node={LAYOUT} path={[]} label="分隔条"
      renderPane={paneId => <div key={paneId}>分组 {paneId}</div>} onRatio={onRatio} />)

    const divider = screen.getByRole('separator', { name: '分隔条' })
    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    fireEvent.keyDown(divider, { key: 'ArrowLeft' })
    fireEvent.keyDown(divider, { key: 'Enter' })

    expect(onRatio.mock.calls).toEqual([[[], 0.52], [[], 0.48]])
  })

  it('ignores a drag when the container has no measured span', () => {
    const onRatio = vi.fn()
    render(<TerminalSplit node={LAYOUT} path={[]} label="分隔条"
      renderPane={paneId => <div key={paneId}>分组 {paneId}</div>} onRatio={onRatio} />)

    fireEvent.pointerDown(screen.getByRole('separator', { name: '分隔条' }), { clientX: 0 })
    fireEvent.pointerMove(window, { clientX: 40 })

    expect(onRatio).not.toHaveBeenCalled()
  })
})
