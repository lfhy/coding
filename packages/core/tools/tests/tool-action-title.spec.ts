import { describe, expect, it } from 'vitest'
import { toolActionTitle, toolCallPreview, toolResultPreview } from '../src/tool-action-title.ts'

describe('思维导图的工具行动说明', () => {
  it.each([
    ['read', '读取思维导图'],
    ['create', '新建思维导图'],
    ['edit', '编辑思维导图'],
  ])('按 %s 动作显示 %s，不泄露调用参数', (action, title) => {
    expect(toolActionTitle('notes_mindmap', JSON.stringify({ action, revision: 'internal-revision' }))).toBe(title)
  })

  it('参数尚未闭合或动作未知时只显示导图操作', () => {
    expect(toolActionTitle('notes_mindmap', '{"action":')).toBe('操作思维导图')
    expect(toolActionTitle('notes_mindmap', '{"action":"future"}')).toBe('操作思维导图')
  })
})

describe('流程图的工具行动说明', () => {
  it.each([
    ['read', '读取流程图'],
    ['create', '新建流程图'],
    ['edit', '编辑流程图'],
  ])('按 %s 动作显示 %s，不泄露调用参数', (action, title) => {
    expect(toolActionTitle('notes_flowchart', JSON.stringify({ action, revision: 'internal-revision' }))).toBe(title)
  })

  it('参数尚未闭合或动作未知时只显示流程图操作', () => {
    expect(toolActionTitle('notes_flowchart', '{"action":')).toBe('操作流程图')
    expect(toolActionTitle('notes_flowchart', '{"action":"future"}')).toBe('操作流程图')
  })
})

describe('办公笔记的工具行动说明', () => {
  it.each([
    ['read', '读取办公笔记'],
    ['create', '新建办公笔记'],
    ['edit', '编辑办公笔记'],
    ['export', '导出办公笔记'],
  ])('在 %s 调用中显示 %s', (action, title) => {
    expect(toolActionTitle('notes_office', JSON.stringify({ action, path: 'hidden' }))).toBe(title)
  })

  it('参数尚未闭合或动作未知时显示通用标题', () => {
    expect(toolActionTitle('notes_office', '{"action":')).toBe('操作办公笔记')
    expect(toolActionTitle('notes_office', '{"action":"future"}')).toBe('操作办公笔记')
  })
})

describe('跨主机执行的工具行动说明', () => {
  it('把主机放在动作里，命令只进折叠行摘要', () => {
    const argsRaw = JSON.stringify({ host: 'me@build.example.com:2222', command: 'pnpm test\n--watch' })
    expect(toolActionTitle('remote_host_exec', argsRaw)).toBe('在 me@build.example.com:2222 上执行命令')
    expect(toolCallPreview('remote_host_exec', argsRaw)).toBe('pnpm test')
  })

  it('参数尚未闭合或缺少主机时保留静态标题', () => {
    expect(toolActionTitle('remote_host_exec', '{"host":')).toBe('在主机上执行命令')
    expect(toolActionTitle('remote_host_exec')).toBe('在主机上执行命令')
    // 空主机不代表任何一台机器，不能拼出「在  上执行命令」。
    expect(toolActionTitle('remote_host_exec', '{"host":"","command":"ls"}')).toBe('在主机上执行命令')
    expect(toolCallPreview('remote_host_exec', '{"host":"local"}')).toBeUndefined()
  })

  it('主机列表只有固定动作，没有可展示参数', () => {
    expect(toolActionTitle('remote_host_list')).toBe('查看可用主机')
    expect(toolCallPreview('remote_host_list', '{}')).toBeUndefined()
  })
})

describe('笔记标签的工具行动说明', () => {
  it('读取标签是固定动作，不展示内部参数', () => {
    expect(toolActionTitle('notes_tabs', '{}')).toBe('读取笔记标签')
    expect(toolCallPreview('notes_tabs', JSON.stringify({ sessionId: 'private' }))).toBeUndefined()
  })
})

describe('主机清单的结果回执', () => {
  it('把首行的数量读成用户可读的台数', () => {
    const output = '5 hosts (1 local, 4 ssh)\nlocal · local · Local host · /Users/me'
    expect(toolResultPreview('remote_host_list', output, false)).toBe('5 台主机：本机 1 台、SSH 主机 4 台')
  })

  it('只有本机时不编造工作区', () => {
    const output = '1 host (1 local, 0 ssh)\nlocal · local · Local host · /Users/me'
    expect(toolResultPreview('remote_host_list', output, false)).toBe('1 台主机：仅本机')
  })

  it('格式不符或调用失败时不接管结果展示', () => {
    expect(toolResultPreview('remote_host_list', 'local\tlocal\t/Users/me\tLocal host', false)).toBeUndefined()
    expect(toolResultPreview('remote_host_list', '5 hosts (1 local, 4 ssh)', true)).toBeUndefined()
  })
})

describe('删除调用的动作与目标', () => {
  it('单个路径显示目标，多个路径显示首个路径和数量', () => {
    expect(toolArgsPreviewOf({ file_path: 'src/a.ts' })).toBe('src/a.ts')
    expect(toolArgsPreviewOf({ file_path: ['src/a.ts', 'src/b.ts'] })).toBe('src/a.ts 等 2 个文件')
  })

  it('没有可用目标时不给预览，动作标题仍固定为删除', () => {
    expect(toolArgsPreviewOf({ file_path: [] })).toBeUndefined()
    expect(toolArgsPreviewOf({ file_path: [1, null] })).toBeUndefined()
    expect(toolArgsPreviewOf({})).toBeUndefined()
    expect(toolActionTitle('delete_file')).toBe('Delete')
  })

  it('已有友好说明时把目标放在前面，不让说明遮住文件', () => {
    expect(toolCallPreview('delete_file', JSON.stringify({ file_path: 'src/a.ts' }), '清理临时文件'))
      .toBe('src/a.ts · 清理临时文件')
    expect(toolCallPreview('delete_file', JSON.stringify({ file_path: 'src/a.ts' }))).toBe('src/a.ts')
  })
})

describe('停止后台任务的折叠行', () => {
  it('把任务 id 与模型给出的原因一起放进摘要', () => {
    const argsRaw = JSON.stringify({ job_id: 'bash-5', reason: '用新产物重启验证实例' })
    expect(toolCallPreview('job_kill', argsRaw)).toBe('bash-5 · 用新产物重启验证实例')
  })

  it('原因缺失、为空或多行时只保留可读的第一行', () => {
    expect(toolCallPreview('job_kill', JSON.stringify({ job_id: 'bash-5' }))).toBe('bash-5')
    expect(toolCallPreview('job_kill', JSON.stringify({ job_id: 'bash-5', reason: '   ' }))).toBe('bash-5')
    expect(toolCallPreview('job_kill', JSON.stringify({ job_id: 'bash-5', reason: '重启验证\n细节留在详情' })))
      .toBe('bash-5 · 重启验证')
  })

  it('参数尚未闭合或缺少任务 id 时不给摘要', () => {
    expect(toolCallPreview('job_kill', '{"job_id":')).toBeUndefined()
    expect(toolCallPreview('job_kill', JSON.stringify({ reason: '停机' }))).toBeUndefined()
    expect(toolCallPreview('job_kill', JSON.stringify({ job_id: '', reason: '停机' }))).toBeUndefined()
  })
})

/** 用该工具自己的 JSON 参数走一遍折叠行预览。 */
function toolArgsPreviewOf(args: Record<string, unknown>): string | undefined {
  return toolCallPreview('delete_file', JSON.stringify(args))
}

describe('update_file 别名', () => {
  it('与 edit 共用动作标题，并把目标路径放进折叠行', () => {
    expect(toolActionTitle('update_file')).toBe(toolActionTitle('edit'))
    expect(toolCallPreview('update_file', JSON.stringify({ file_path: 'src/a.ts' }))).toBe('src/a.ts')
  })
})

describe('工具搜索的回执', () => {
  it('只读完整结果中的总数，不基于当前页长度推断', () => {
    expect(toolResultPreview('tool_search', '{"matches":[{}],"total":10}', false)).toBe('找到 10 个工具')
    expect(toolResultPreview('tool_search', '{"matches":[],"total":0}', false)).toBe('没有匹配的工具')
    expect(toolResultPreview('tool_search', '{"matches":[{}],"total":0}', false)).toBeUndefined()
    expect(toolResultPreview('tool_search', '{"matches":', false)).toBeUndefined()
    expect(toolResultPreview('tool_search', '{"matches":[],"total":1}', true)).toBeUndefined()
  })
})
