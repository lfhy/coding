/** 流程图的编辑动作由 draw.io 维护，本包不再复制一套本地 JSON 变更器。 */
import { describe, expect, it } from 'vitest'
import type { FlowchartDocument } from '../src/client/wire.ts'

describe('draw.io 文档边界', () => {
  it('编辑器文档是完整 XML 字符串，不是自有节点对象', () => {
    const document: FlowchartDocument = '<mxfile/>'
    expect(typeof document).toBe('string')
    expect(document).toMatch(/^<mxfile/u)
  })
})
