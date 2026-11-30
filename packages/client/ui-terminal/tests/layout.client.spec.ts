/** 分屏树的插入、折叠、比例与顺序。 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPLIT_RATIO, clampRatio, dropSideOf, insertPane, paneIdsOf, removePane, setSplitRatio,
  splitAtSide, swapPaneIds,
  type TerminalLayoutNode,
} from '../src/client/terminal-layout.ts'

describe('terminal layout', () => {
  it('creates a single leaf for an empty tree', () => {
    expect(insertPane(null, null, 'row', 'a')).toEqual({ kind: 'pane', paneId: 'a' })
  })

  it('splits beside the target pane and appends when the target is unknown', () => {
    const root = insertPane(null, null, 'row', 'a')
    const split = insertPane(root, 'a', 'column', 'b')
    expect(split).toEqual({
      kind: 'split', orientation: 'column', ratio: DEFAULT_SPLIT_RATIO,
      children: [{ kind: 'pane', paneId: 'a' }, { kind: 'pane', paneId: 'b' }],
    })
    const appended = insertPane(split, 'missing', 'row', 'c')
    expect(appended.kind).toBe('split')
    expect(paneIdsOf(appended)).toEqual(['a', 'b', 'c'])
  })

  it('keeps nested splits when a pane is inserted into a branch', () => {
    const first = insertPane(null, null, 'row', 'a')
    const second = insertPane(first, 'a', 'column', 'b')
    const third = insertPane(second, 'b', 'row', 'c')
    expect(paneIdsOf(third)).toEqual(['a', 'b', 'c'])
  })

  it('collapses the parent when a pane is removed', () => {
    const first = insertPane(null, null, 'row', 'a')
    const second = insertPane(first, 'a', 'row', 'b')
    expect(removePane(second, 'a')).toEqual({ kind: 'pane', paneId: 'b' })
    expect(removePane(second, 'b')).toEqual({ kind: 'pane', paneId: 'a' })
    expect(removePane(second, 'missing')).toEqual(second)
    expect(removePane({ kind: 'pane', paneId: 'a' }, 'a')).toBe(null)
    expect(removePane(null, 'a')).toBe(null)
  })

  it('updates a split ratio by path and clamps it', () => {
    const first = insertPane(null, null, 'row', 'a')
    const second = insertPane(first, 'a', 'column', 'b')
    const updated = setSplitRatio(second, [], 0.7)
    expect(updated).toMatchObject({ ratio: 0.7 })
    expect(setSplitRatio(second, [], 0.1)).toMatchObject({ ratio: 0.2 })
    const nested = insertPane(second, 'b', 'row', 'c')
    const resized = setSplitRatio(nested, [1], 0.75) as Extract<TerminalLayoutNode, { kind: 'split' }>
    expect(resized.children[1]).toMatchObject({ ratio: 0.75 })
    expect(setSplitRatio(second, [0], 0.5)).toEqual(second)
    expect(setSplitRatio(null, [], 0.5)).toBe(null)
  })

  it('inserts the new pane before the target when dropped on the left or top', () => {
    const root = insertPane(null, null, 'row', 'a')
    const before = insertPane(root, 'a', 'row', 'b', 'before')
    expect(paneIdsOf(before)).toEqual(['b', 'a'])
    const appended = insertPane(root, 'a', 'row', 'c', 'after')
    expect(paneIdsOf(appended)).toEqual(['a', 'c'])
    expect(paneIdsOf(insertPane(null, null, 'row', 'solo', 'before'))).toEqual(['solo'])
    expect(paneIdsOf(insertPane(root, 'missing', 'row', 'd', 'before'))).toEqual(['d', 'a'])
  })

  it('swaps two panes without changing the tree shape', () => {
    const root = insertPane(insertPane(null, null, 'row', 'a'), 'a', 'column', 'b')
    expect(paneIdsOf(swapPaneIds(root, 'a', 'b'))).toEqual(['b', 'a'])
    expect(paneIdsOf(swapPaneIds(root, 'a', 'missing'))).toEqual(['a', 'b'])
    expect(paneIdsOf(swapPaneIds(root, 'a', 'a'))).toEqual(['a', 'b'])
    expect(swapPaneIds(null, 'a', 'b')).toBe(null)
  })

  it('picks the nearest edge for a drop point', () => {
    const rect = { left: 0, top: 0, width: 200, height: 100 }
    expect(dropSideOf(rect, 10, 50)).toBe('left')
    expect(dropSideOf(rect, 190, 50)).toBe('right')
    expect(dropSideOf(rect, 100, 5)).toBe('top')
    expect(dropSideOf(rect, 100, 95)).toBe('bottom')
  })

  it('maps each drop side to an orientation and placement', () => {
    expect(splitAtSide('left')).toEqual({ orientation: 'row', placement: 'before' })
    expect(splitAtSide('right')).toEqual({ orientation: 'row', placement: 'after' })
    expect(splitAtSide('top')).toEqual({ orientation: 'column', placement: 'before' })
    expect(splitAtSide('bottom')).toEqual({ orientation: 'column', placement: 'after' })
  })

  it('clamps non-finite and out-of-range ratios', () => {
    expect(clampRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO)
    expect(clampRatio(0)).toBe(0.2)
    expect(clampRatio(2)).toBe(0.8)
  })
})
