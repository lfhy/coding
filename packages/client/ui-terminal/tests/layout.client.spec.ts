/** 分屏树的插入、折叠、比例与顺序。 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPLIT_RATIO, clampRatio, insertPane, paneIdsOf, removePane, setSplitRatio,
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

  it('clamps non-finite and out-of-range ratios', () => {
    expect(clampRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO)
    expect(clampRatio(0)).toBe(0.2)
    expect(clampRatio(2)).toBe(0.8)
  })
})
