// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from 'coding-client-test-runtime'
import type { ImageAttachmentRef } from 'coding-attachment'
import type { RunningToolCall, ToolResultNode } from 'coding-client-runtime/client'
import { zh } from 'coding-client-ui-conversation/src/client/locales.ts'
import { zh as commonZh } from 'coding-client-locale/src/locales/zh.ts'
import { classifyTool, resultText, toolRowModel } from '../src/client/tool/models/tool-call-model.ts'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'

afterEach(() => {
  cleanup()
})

// Mirrors the real lookup chain (conversation namespace, then common).
const t: GenericToolCardProps['t'] = makeTranslate(zh, commonZh)

const running = (over?: Partial<RunningToolCall>): RunningToolCall => ({
  callId: 'c1', name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}',
  turn: 1, step: 1, time: 1_000, callView: null, subCalls: [], ...over,
})

const result = (over?: Partial<ToolResultNode>): ToolResultNode => ({
  kind: 'tool-result', seq: 10, time: 2_000, callId: 'c1',
  call: { name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}' },
  callTime: 1_000,
  content: [], isError: false, callView: null, resultView: null, subCalls: [], ...over,
})

describe('tool-call-model', () => {
  it('classifies known tools and falls back to others', () => {
    expect(classifyTool('bash')).toBe('bash')
    expect(classifyTool('exec_command')).toBe('bash')
    expect(classifyTool('pwsh')).toBe('bash')
    expect(classifyTool('read')).toBe('read')
    expect(classifyTool('web_fetch')).toBe('read')
    expect(classifyTool('web_search')).toBe('search')
    expect(classifyTool('grep')).toBe('search')
    expect(classifyTool('write')).toBe('write')
    expect(classifyTool('edit')).toBe('edit')
    // update_file 是 edit 的别名：同一行变体，标题与目标都按编辑显示。
    expect(classifyTool('update_file')).toBe('edit')
    expect(classifyTool('apply_patch')).toBe('edit')
    expect(classifyTool('delete_file')).toBe('delete')
    expect(classifyTool('cordis_runtime_inspect')).toBe('read')
    // The v3 run-control verbs: `others` is the decided intent, not an
    // unclassified default (there is no program to show and no file to open).
    expect(classifyTool('cordis_run')).toBe('others')
    expect(classifyTool('cordis_stop')).toBe('others')
    expect(classifyTool('cordis_undefine')).toBe('others')
    expect(classifyTool('todo_write')).toBe('others')
  })

  it.each(['__proto__', 'constructor', 'toString'])('renders legal inherited names safely: %s', (name) => {
    const block = running({ name, argsRaw: JSON.stringify({ value: 'safe', display_description: '执行操作' }) })
    expect(classifyTool(name)).toBe('others')
    const model = toolRowModel(name, block)
    expect(model.variant).toBe('others')
    expect(model.title).toBe('Tool call')
    expect(model.summary).toBe('执行操作')
    expect(model.body).toContain('"value": "safe"')
  })

  it('names each cordis verb instead of leaving it a bare tool call', () => {
    // Every define/run pair the model makes puts a row in the flow, so the
    // generic "Tool call · cordis_run · dyn-1" fallback is user-visible slop.
    const titleOf = (name: string) => toolRowModel(name, running({ name, argsRaw: '{"id":"dyn-1"}' }))
    expect(titleOf('cordis_run').title).toBe('Run Cordis Plugin')
    expect(titleOf('cordis_stop').title).toBe('Stop Cordis Plugin')
    expect(titleOf('cordis_undefine').title).toBe('Remove Cordis Plugin')
    // An owned title takes the tool name out of the summary slot, leaving the
    // package id as the only mutable text.
    expect(titleOf('cordis_run').summary).toBe('dyn-1')
  })

  it('leaves cordis_define to its own keyed toolview', () => {
    // ui-cordis registers a keyed `tool.call.toolview` entry for cordis_define,
    // and a keyed hit replaces the generic row (this model is only reached
    // through the dispatch fallback). A mapping here would be unreachable, and a
    // title here would be a second answer to what the card already renders.
    const model = toolRowModel('cordis_define', running({ name: 'cordis_define', argsRaw: '{"name":"clock"}' }))
    expect(model.variant).toBe('others')
    expect(model.title).toBe('Tool call')
  })

  it('has dropped the v2 mount verbs that no longer exist', () => {
    // Keeping them would be a mapping for a tool nothing can call.
    expect(classifyTool('cordis_mount')).toBe('others')
    expect(toolRowModel('cordis_mount', running({ name: 'cordis_mount', argsRaw: '{}' })).title).toBe('Tool call')
    expect(toolRowModel('cordis_unmount', running({ name: 'cordis_unmount', argsRaw: '{}' })).title).toBe('Tool call')
  })

  it.each([
    ['tool_search', '{"query":"calendar","offset":4}', '搜索外部工具', 'calendar'],
    ['tool_call', '{"name":"mcp__docs__add","arguments":{"text":"private"}}', '调用外部工具', 'mcp__docs__add'],
  ])('只在 %s 运行和回放时展示查询或目标', (name, argsRaw, title, summary) => {
    expect(toolRowModel(name, running({ name, argsRaw }))).toMatchObject({ title, summary })
    expect(toolRowModel(name, result({ call: { name, argsRaw } }))).toMatchObject({ title, summary })
    expect(toolRowModel(name, running({ name, argsRaw: '{' }))).toMatchObject({ title, summary: '' })
  })

  it('工具搜索结算后保留查询和总命中数，完整参数定义只出现在详情', () => {
    const text = JSON.stringify({ matches: [{ name: 'calendar_list', parameters: { internal: 'details' } }], total: 9 })
    const row = toolRowModel('tool_search', result({
      call: { name: 'tool_search', argsRaw: '{"query":"calendar"}' }, content: [{ type: 'text', text }],
    }))
    expect(row).toMatchObject({ summary: 'calendar · 找到 9 个工具', output: text })
  })

  it('names the host of a cross-host command instead of the bare tool name', () => {
    const argsRaw = JSON.stringify({ host: 'me@build.example.com:2222', command: 'pnpm test\n--watch', cwd: 'app' })
    const model = toolRowModel('remote_host_exec', running({ name: 'remote_host_exec', argsRaw }))
    expect(model.title).toBe('在 me@build.example.com:2222 上执行命令')
    // 命令是这次调用的业务对象；工作目录与超时留在展开详情。
    expect(model.summary).toBe('pnpm test')
  })

  it('summarizes a settled host list by its host counts', () => {
    const text = '5 hosts (1 local, 4 ssh)\nlocal · local · Local host · /Users/me'
    const model = toolRowModel('remote_host_list', result({
      call: { name: 'remote_host_list', argsRaw: '{}' },
      content: [{ type: 'text', text }],
    }))
    expect(model.title).toBe('查看可用主机')
    expect(model.summary).toBe('5 台主机：本机 1 台、SSH 主机 4 台')
  })

  it('gives the pwsh shell row the bash family treatment with its own title', () => {
    const m = toolRowModel('pwsh', running())
    expect(m.variant).toBe('bash')
    expect(m.title).toBe('Pwsh')
  })

  it('derives state across running/ok/error/interrupted', () => {
    expect(toolRowModel('bash', running()).state).toBe('running')
    expect(toolRowModel('bash', result()).state).toBe('ok')
    expect(toolRowModel('bash', result({ isError: true })).state).toBe('error')
    expect(toolRowModel('bash', result({ isError: true, error: { name: 'E', code: 'interrupted' } })).state).toBe('stopped')
  })

  it('derives the bash summary from description over command', () => {
    const m = toolRowModel('bash', running())
    expect(m.title).toBe('Bash')
    expect(m.summary).toBe('List files')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' })).summary).toBe('pwd')
  })

  it('uses summary for ordinary tools without exposing input data', () => {
    const argsRaw = JSON.stringify({ command: 'echo private', summary: '检查当前目录' })
    const model = toolRowModel('unregistered_tool', running({ name: 'unregistered_tool', argsRaw }))
    expect(model.summary).toBe('检查当前目录')
    expect(model.body).not.toBeNull()
    const view = render(<GenericToolCard {...{
      callId: 'c1', toolName: 'unregistered_tool', block: running({ name: 'unregistered_tool', argsRaw }), openFile: vi.fn(), t,
    }} />)
    expect(view.getByText('检查当前目录')).toBeTruthy()
    expect(view.container.textContent).not.toContain('private')
    fireEvent.click(view.getByRole('button', { name: /检查当前目录/ }))
    expect(view.container.textContent).toContain('private')
  })

  it('uses the historical display_description when summary is absent', () => {
    const argsRaw = JSON.stringify({ query: 'private', display_description: '历史操作说明' })
    expect(toolRowModel('web_search', running({ name: 'web_search', argsRaw })).summary).toBe('历史操作说明')
  })

  it.each([
    ['browser_close', '关闭浏览器'],
    ['browser_record', '录制网页动效'],
    ['browser_screenshot', '截取网页画面'],
    ['browser_snapshot', '查看网页'],
    ['browser_auth_flush', '保存浏览器登录状态'],
    ['browser_doctor', '检查浏览器环境'],
    ['browser_status', '查看浏览器状态'],
    ['computer_list_apps', '查看应用列表'],
    ['cordis_inspect_list', 'Browse plugin capabilities'],
    ['terminal_list', 'List terminals'],
    ['remote_host_list', '查看可用主机'],
    ['notes_tabs', '读取笔记标签'],
    ['canvas_state', 'View canvas'],
    ['ppt_templates', '浏览演示模板'],
    ['schedule_list', '查看提醒'],
    ['report', 'Report result'],
    ['validate_gen_ui', '校验UI语法'],
    ['set_status', '更新当前进度'],
  ])('shows a friendly action title for %s', (name, title) => {
    const argsRaw = JSON.stringify({ internalValue: 'private' })
    const model = toolRowModel(name, running({ name, argsRaw }))
    expect(model.title).toBe(title)
    expect(model.summary).toBe('')
    const view = render(<GenericToolCard {...{
      callId: 'c1', toolName: name, block: running({ name, argsRaw }), openFile: vi.fn(), t,
    }} />)
    expect(view.getByText(title)).toBeTruthy()
    expect(view.container.textContent).not.toContain('private')
  })

  it.each([
    ['wait_agent', 'Wait for agents'],
    ['list_agents', 'List agents'],
    ['list_subagent_models', 'Browse models'],
    ['memory_list', 'List memory'],
  ])('uses only a static title for %s', (name, title) => {
    for (const argsRaw of ['{}', JSON.stringify({ summary: '不应显示', display_description: '历史说明' })]) {
      const model = toolRowModel(name, running({ name, argsRaw }))
      expect(model.title).toBe(title)
      expect(model.summary).toBe('')
      expect(model.displayDescription).toBeUndefined()
    }
  })

  it('uses summary for MCP tools as the friendly display description', () => {
    const name = 'mcp__server__tool'
    const argsRaw = JSON.stringify({ summary: '业务参数', display_description: '历史说明' })
    const model = toolRowModel(name, running({ name, argsRaw }))
    expect(model.summary).toBe('业务参数')
    expect(model.displayDescription).toBe('业务参数')
    expect(model.body).toContain('"summary": "业务参数"')
  })

  it('prefers the existing description of shell, code and delegation tools over summary', () => {
    for (const name of ['bash', 'exec_command', 'run_code', 'spawn_agent']) {
      const argsRaw = JSON.stringify({ description: '检查已有说明', summary: '不应抢占', display_description: '历史说明' })
      const model = toolRowModel(name, running({ name, argsRaw }))
      expect(model.summary).toBe('检查已有说明')
    }
  })

  it('keeps a running code call expandable when it has an existing description', () => {
    const argsRaw = JSON.stringify({ code: 'return 42', description: 'Execute program' })
    const view = render(<GenericToolCard {...{
      callId: 'c1', toolName: 'run_code', block: running({ name: 'run_code', argsRaw }), openFile: vi.fn(), t,
    }} />)
    expect(view.getByText('Execute program')).toBeTruthy()
    expect(view.container.textContent).not.toContain('return 42')
    fireEvent.click(view.getByRole('button', { name: /Execute program/ }))
    expect(view.container.textContent).toContain('return 42')
  })

  it('keeps summaries single-line and falls back for opaque args', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"a\\nb"}' })).summary).toBe('a')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/tmp/x.ts"}' })).summary).toBe('/tmp/x.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    // 未知工具或异常参数只留在输入详情，不进入折叠行。
    for (const argsRaw of ['{"n":1}', 'not json']) {
      const model = toolRowModel('x', running({ argsRaw }))
      expect(model.summary).toBe('')
      expect(model.title).toBe('Tool call')
    }
    expect(toolRowModel('x', running({ argsRaw: '' })).summary).toBe('')
    expect(toolRowModel('', running({ argsRaw: '' })).summary).toBe('')
    expect(toolRowModel('external_action', running({ argsRaw: '{"description":"不可靠的工具描述"}' })).summary).toBe('')
  })

  it('shows a patch target instead of the patch body, including multiple files and incomplete input', () => {
    const patch = (input: string) => toolRowModel('apply_patch', running({
      name: 'apply_patch', argsRaw: JSON.stringify({ input }),
    }))
    expect(patch('*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n*** End Patch').summary)
      .toBe('src/app.ts')
    const withDescription = JSON.stringify({
      input: '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n*** End Patch',
      display_description: '修改页面',
    })
    const described = running({ name: 'apply_patch', argsRaw: withDescription })
    expect(toolRowModel('apply_patch', described).summary).toBe('src/app.ts · 修改页面')
    const view = render(<GenericToolCard {...{
      callId: 'c1', toolName: 'apply_patch', block: described, openFile: vi.fn(), t,
    }} />)
    expect(view.getByText('src/app.ts · 修改页面')).toBeTruthy()
    expect(patch('*** Begin Patch\n*** Add File: src/a.ts\n+x\n*** Update File: src/b.ts\n@@').summary)
      .toBe('src/a.ts 等 2 个文件')
    expect(patch('*** Begin Patch\r\n*** Update File: src/win.ts\r\n@@\r\n-old\r\n+new\r\n*** End Patch').summary)
      .toBe('src/win.ts')
    expect(patch('*** Begin Patch\n+*** Update File: fake.ts\n*** End Patch').summary).toBe('')
    expect(patch('*** Begin Patch').summary).toBe('')
    expect(toolRowModel('apply_patch', running({ name: 'apply_patch', argsRaw: '{"input":"*** Begin' })).summary)
      .toBe('')
  })

  it('shows what a delete call targets instead of only its action', () => {
    expect(toolRowModel('delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":"src/a.ts"}' })))
      .toMatchObject({ variant: 'delete', title: 'Delete', summary: 'src/a.ts' })
    expect(toolRowModel('delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":["src/a.ts","src/b.ts"]}' })))
      .toMatchObject({ summary: 'src/a.ts 等 2 个文件' })
    // 空数组、非法项与非数组参数都不进入摘要。
    expect(toolRowModel('delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":[]}' })).summary).toBe('')
    expect(toolRowModel('delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":[1,null]}' })).summary).toBe('')
    expect(toolRowModel('delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":""}' })).summary).toBe('')
    // 单目标路径同样按会话工作区缩短，并换成垃圾桶图标而不是铅笔。
    expect(toolRowModel(
      'delete_file', running({ name: 'delete_file', argsRaw: '{"file_path":"/Users/u/ws/src/x.ts"}' }), '/Users/u/ws',
    ).summary).toBe('src/x.ts')
    const view = render(<GenericToolCard {...{
      callId: 'c1', toolName: 'delete_file', block: running({ name: 'delete_file', argsRaw: '{"file_path":"src/a.ts"}' }),
      openFile: vi.fn(), t,
    }} />)
    expect(view.getByText('src/a.ts')).toBeTruthy()
  })

  it('names common tools without echoing raw parameters into the collapsed row', () => {
    expect(toolRowModel('apply_patch', running({ argsRaw: '{"input":"*** Begin Patch"}' }))).toMatchObject({
      title: 'Apply patch', summary: '', variant: 'edit',
    })
    expect(toolRowModel('spawn_agent', running({ argsRaw: '{"description":"Check routes","prompt":"secret"}' })))
      .toMatchObject({ title: 'Delegate task', summary: 'Check routes' })
    expect(toolRowModel('memory_save', running({ argsRaw: '{"content":"secret"}' })))
      .toMatchObject({ title: 'Save memory', summary: '' })
    expect(toolRowModel('browser_screenshot', running({ argsRaw: '{"url":"https://example.com"}' })))
      .toMatchObject({ title: '截取网页画面', summary: '' })
    expect(toolRowModel('browser_click', running({ name: 'browser_click', argsRaw: '{"label":"确认按钮","selector":"#secret"}' })))
      .toMatchObject({ title: '点击网页元素', summary: '确认按钮' })
    expect(toolRowModel('browser_js', running({ name: 'browser_js', argsRaw: '{"expression":"window.secret"}' })))
      .toMatchObject({ title: '执行网页脚本', summary: '' })
    expect(toolRowModel('str_replace_editor', running({ name: 'str_replace_editor', argsRaw: '{"command":"view","path":"src/a.ts"}' })))
      .toMatchObject({ title: 'Edit file', summary: 'src/a.ts' })
    expect(toolRowModel('terminal_open', running({ name: 'terminal_open', argsRaw: '{}' })).title).toBe('打开终端')
    expect(toolRowModel('session_search', running({ name: 'session_search', argsRaw: '{}' })).title).toBe('搜索历史会话')
    expect(toolRowModel('lsp', running({ name: 'lsp', argsRaw: '{"file_path":"src/a.ts","line":1,"character":1}' })))
      .toMatchObject({ title: '查询代码定义与引用', summary: 'src/a.ts' })
  })

  it.each([
    [{ session_id: 'bash-1', chars: '', yield_time_ms: 0 }, '读取后台任务输出'],
    [{ session_id: 'bash-1', chars: '', yield_time_ms: 30_000 }, '等待后台任务输出'],
    [{ session_id: 'bash-1', chars: 'secret input' }, '向后台任务输入'],
    [{ session_id: 'bash-1', chars: '\u0003' }, '停止后台任务'],
    [{ session_id: 'bash-1', chars: '\\u0003' }, '停止后台任务'],
  ])('distinguishes background control action for %j', (args, title) => {
    const block = running({ name: 'write_stdin', argsRaw: JSON.stringify(args) })
    const model = toolRowModel('write_stdin', block)
    expect(model).toMatchObject({ title, summary: '' })
    const view = render(<GenericToolCard {...{ callId: 'c1', toolName: 'write_stdin', block, openFile: vi.fn(), t }} />)
    expect(view.getByText(title)).toBeTruthy()
    expect(view.container.textContent).not.toContain('secret input')
  })

  it('shows which background job a stop call targets and why', () => {
    const argsRaw = JSON.stringify({ job_id: 'bash-5', reason: '用新产物重启验证实例' })
    const block = result({
      call: { name: 'job_kill', argsRaw },
      content: [{ type: 'text', text: 'requested cancellation of job bash-5' }],
    })
    const model = toolRowModel('job_kill', block)
    expect(model).toMatchObject({ title: 'Stop job', summary: 'bash-5 · 用新产物重启验证实例' })
    const view = render(<GenericToolCard {...{ callId: 'c1', toolName: 'job_kill', block, openFile: vi.fn(), t }} />)
    expect(view.getByText('bash-5 · 用新产物重启验证实例')).toBeTruthy()
  })

  it('shows accepted subagent messages without echoing message content or implying the agent has read it', () => {
    const argsRaw = JSON.stringify({ subagent_id: 'child-1', message: 'secret instructions' })
    for (const [name, output, title, summary] of [
      ['send_message', 'message accepted for next-step delivery to subagent child-1', '向子代理发送消息', '消息已接受，等待处理'],
      ['followup_task', 'message accepted for next-turn delivery to subagent child-1', '安排子代理后续任务', '后续任务已安排，等待执行'],
    ] as const) {
      const block = result({ call: { name, argsRaw }, content: [{ type: 'text', text: output }] })
      const model = toolRowModel(name, block)
      expect(model).toMatchObject({ title, summary, errorSummary: null, output })
      const view = render(<GenericToolCard {...{ callId: 'c1', toolName: name, block, openFile: vi.fn(), t }} />)
      expect(view.getByText(summary)).toBeTruthy()
      expect(view.container.textContent).not.toContain('child-1')
      expect(view.container.textContent).not.toContain('secret instructions')
    }
    const failure = result({
      call: { name: 'send_message', argsRaw }, isError: true,
      content: [{ type: 'text', text: 'subagent private-id unavailable' }],
    })
    expect(toolRowModel('send_message', failure)).toMatchObject({
      summary: '未能确认消息是否送达，请查看详情', errorSummary: null,
    })
    for (const name of ['send_message', 'followup_task']) {
      const unknown = result({
        call: { name, argsRaw }, content: [{ type: 'text', text: 'private unknown receipt' }],
      })
      expect(toolRowModel(name, unknown)).toMatchObject({ summary: '消息状态未确认，请查看详情', errorSummary: null })
      expect(toolRowModel(name, result({ call: { name, argsRaw }, content: [] })).summary)
        .toBe('消息状态未确认，请查看详情')
    }
  })

  it.each([
    ['(no new output)\n[status: running]', '任务仍在运行'],
    ['done\n[status: completed]', '任务已结束，结果见详情'],
    ['(no new output)\n[status: stopping]', '任务正在停止'],
    ['(no new output)\n[status: killed]', '任务已停止'],
    ['error details\n[status: failed, exit code: 1]', '任务运行失败，请查看详情'],
  ])('shows the background task status without showing the stdout for %s', (output, summary) => {
    const block = result({
      call: { name: 'write_stdin', argsRaw: '{"session_id":"bash-1","chars":""}' },
      content: [{ type: 'text', text: output }],
    })
    const model = toolRowModel('write_stdin', block)
    expect(model).toMatchObject({ title: '等待后台任务输出', summary, output })
    const view = render(<GenericToolCard {...{ callId: 'c1', toolName: 'write_stdin', block, openFile: vi.fn(), t }} />)
    expect(view.getByText(summary)).toBeTruthy()
    expect(view.container.textContent).not.toContain('error details')
  })

  it('keeps private errors out of the collapsed background and message rows', () => {
    for (const name of ['write_stdin', 'send_message']) {
      const argsRaw = name === 'write_stdin'
        ? '{"session_id":"bash-1","chars":""}'
        : '{"subagent_id":"child-1","message":"private payload"}'
      const block = result({
        call: { name, argsRaw }, isError: true,
        content: [{ type: 'text', text: 'private error details' }],
      })
      const model = toolRowModel(name, block)
      expect(model.errorSummary).toBeNull()
      const view = render(<GenericToolCard {...{ callId: 'c1', toolName: name, block, openFile: vi.fn(), t }} />)
      expect(view.container.textContent).not.toContain('private error details')
      expect(view.container.textContent).not.toContain('private payload')
    }
    expect(toolRowModel('write_stdin', result({
      call: { name: 'write_stdin', argsRaw: '{"session_id":"bash-1"}' },
      content: [{ type: 'text', text: 'private status not recognized' }],
    })).summary).toBe('任务状态未确认，请查看详情')
  })

  it('joins multi-query web search arguments in the summary', () => {
    expect(toolRowModel('web_search', running({
      name: 'web_search',
      argsRaw: '{"queries":["first query","second\\nquery"]}',
    })).summary).toBe('first query, second')
  })

  it('exposes filePath for path/file_path args and skips URL-only reads', () => {
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('web_fetch', running({ name: 'web_fetch', argsRaw: '{"url":"https://example.com"}' })).filePath)
      .toBeUndefined()
    expect(toolRowModel('bash', running()).filePath).toBeUndefined()
  })

  it('displays workspace-rooted paths relative to the session cwd', () => {
    const cwd = '/Users/u/ws/'
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"/Users/u/ws/src/x.ts"}' }), cwd).summary).toBe('src/x.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), cwd).summary).toBe('a.md')
    // Paths outside the workspace (and non-path summaries) stay verbatim.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/etc/hosts"}' }), cwd).summary).toBe('/etc/hosts')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' }), cwd).summary).toBe('pwd')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), '').summary).toBe('/Users/u/ws/a.md')
  })

  it('labels built-in skill resources instead of showing their installation path', () => {
    const args = '{"file_path":"${INTERNAL_SKILL_DIR}/coding-skill-stylekit/assets/styles/x.json"}'
    expect(toolRowModel('read', running({ name: 'read', argsRaw: args }), '/tmp/ws').summary)
      .toBe('内置 Skill coding-skill-stylekit/assets/styles/x.json')
  })

  it('abbreviates leftover POSIX home paths after cwd relativization', () => {
    const home = '/Users/u'
    const cwd = '/tmp/ws'
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u"}' }), cwd, home).summary).toBe('~')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/notes.md"}' }), cwd, home).summary)
      .toBe('~/notes.md')
    // Workspace-relative wins: a home-and-cwd descendant stays short, not `~/…`.
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"/Users/u/proj/src/a.ts"}' }),
      '/Users/u/proj',
      home,
    ).summary).toBe('src/a.ts')
    // Prefix boundary: `/Users/u2` is not under `/Users/u`.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u2/a.ts"}' }), cwd, home).summary)
      .toBe('/Users/u2/a.ts')
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"C:\\\\Users\\\\u\\\\a.ts"}' }),
      cwd,
      home,
    ).summary).toBe('C:\\Users\\u\\a.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/a.ts"}' }), cwd).summary)
      .toBe('/Users/u/a.ts')
  })

  it('body pretty-prints JSON args, keeps raw non-JSON, null when empty', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"a":1}' })).body).toBe('{\n  "a": 1\n}')
    expect(toolRowModel('bash', running({ argsRaw: 'raw' })).body).toBe('raw')
    expect(toolRowModel('bash', running({ argsRaw: '' })).body).toBeNull()
    expect(toolRowModel('bash', result({ call: null })).body).toBeNull()
  })

  it('a code row with an empty program falls back to the args JSON envelope', () => {
    expect(toolRowModel('run_code', running({ name: 'run_code', argsRaw: '{"code":""}' })).body)
      .toBe('{\n  "code": ""\n}')
  })

  it('resultText flattens text blocks verbatim, other shapes as JSON, empty error content to name: code', () => {
    expect(resultText(result({ content: [{ type: 'text', text: 'a\nb' }] }))).toBe('a\nb')
    expect(resultText(result({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' } as never] })))
      .toBe(`a\n${JSON.stringify({ type: 'image', data: 'x' }, null, 2)}`)
    expect(resultText(result({ content: [], isError: true, error: { name: 'ToolError', code: 'denied' } })))
      .toBe('ToolError: denied')
    expect(resultText(result({ content: [] }))).toBe('')
  })

  it('extracts returned image blocks into the row model', () => {
    const attachment: ImageAttachmentRef = {
      attachmentId: 'img-1' as never,
      mediaType: 'image/png',
      bytes: 4,
      width: 2,
      height: 2,
    }
    const attachmentBlock = { type: 'image', attachment: attachment as never } as never
    expect(toolRowModel('browser_record', result({ content: [attachmentBlock] })).images)
      .toEqual([attachment])
    expect(toolRowModel('browser_screenshot', result({ content: [attachmentBlock] })).images)
      .toEqual([attachment])
  })

  it('derives output from the settled result and null while running or blank', () => {
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'out' }] })).output).toBe('out')
    expect(toolRowModel('bash', running()).output).toBeNull()
    expect(toolRowModel('bash', result({ content: [] })).output).toBeNull()
  })

  it('derives errorSummary as the first output line on error rows only', () => {
    const failed = result({ content: [{ type: 'text', text: 'boom\ndetail' }], isError: true })
    expect(toolRowModel('bash', failed).errorSummary).toBe('boom')
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'boom' }] })).errorSummary).toBeNull()
    expect(toolRowModel('bash', result({ content: [], isError: true })).errorSummary).toBeNull()
    expect(toolRowModel('bash', running()).errorSummary).toBeNull()
  })

  it('gives Cordis lifecycle tools action titles over their generic variants', () => {
    expect(toolRowModel('cordis_runtime_inspect', running({
      name: 'cordis_runtime_inspect',
      argsRaw: '{"what":"api","name":"tools"}',
    }))).toMatchObject({
      variant: 'read',
      title: 'Inspect',
      summary: 'api',
    })
    expect(toolRowModel('cordis_run', running({
      name: 'cordis_run',
      argsRaw: '{"id":"dyn-2"}',
    }))).toMatchObject({
      variant: 'others',
      title: 'Run Cordis Plugin',
      summary: 'dyn-2',
    })
    expect(toolRowModel('cordis_undefine', result({
      call: { name: 'cordis_undefine', argsRaw: '{"id":"dyn-2"}' },
    }))).toMatchObject({
      variant: 'others',
      title: 'Remove Cordis Plugin',
      summary: 'dyn-2',
    })
  })
})

describe('ToolRow', () => {
  const rowProps = {
    t,
    variant: 'bash' as const, icon: <i data-testid="tool-icon" />, title: 'Bash',
    summary: 'List files', body: '{\n  "a": 1\n}', state: 'ok' as const,
  }

  it('renders leading icon, title and summary while collapsed', () => {
    const view = render(<ToolRow {...rowProps} />)
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('row click expands: chevron leading, summary kept inline, body in the scrolling card', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.getByText(/"a": 1/)).toBeTruthy()
    expect(view.container.querySelector('[class*="ioCard"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('running keeps the icon (row sweep carries the signal); error swaps in a StateDot', () => {
    const runningView = render(<ToolRow {...rowProps} state="running" />)
    expect(runningView.queryByTestId('tool-icon')).not.toBeNull()
    expect(runningView.container.querySelector('[data-state="running"]')).not.toBeNull()
    const errorView = render(<ToolRow {...rowProps} state="error" />)
    expect(errorView.container.querySelector('[data-testid="tool-icon"]')).toBeNull()
    // The dot rides the idle slot, so an expandable error row keeps the
    // icon→chevron hover preview instead of losing it with the icon.
    expect(errorView.container.querySelector('[class*="chevronHover"]')).not.toBeNull()
  })

  it('non-expandable rows render a passive leading slot and no row button', () => {
    const view = render(<ToolRow {...rowProps} body={null} />)
    expect(view.queryByRole('button')).toBeNull()
    expect(view.container.querySelector('[aria-expanded]')).toBeNull()
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
  })

  it('the row toggles from Enter and Space, ignoring other keys', () => {
    const view = render(<ToolRow {...rowProps} />)
    const row = view.getByRole('button')
    fireEvent.keyDown(row, { key: 'Tab' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(row, { key: ' ' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it('file rows expand from the row while the path link opens without toggling', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow {...rowProps} variant="read" title="Read" summary="src/a.ts" filePath="src/a.ts" onOpenFile={open} />,
    )
    const row = view.getByRole('button', { name: /Read/ })
    // Path click opens the file and leaves the row collapsed.
    fireEvent.click(view.getByText('src/a.ts'))
    expect(open).toHaveBeenCalledWith('src/a.ts')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    // Row click (outside the link) expands the args body.
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('keeps a file path link separate from a per-call operation description', () => {
    const open = vi.fn()
    const view = render(<ToolRow {...rowProps} variant="read" title="Read" summary="检查文档"
      filePath="src/a.ts" fileLinkLabel="src/a.ts" onOpenFile={open} />)
    fireEvent.click(view.getByText('检查文档'))
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(view.getByText('src/a.ts'))
    expect(open).toHaveBeenCalledWith('src/a.ts')
  })

  it('a file path without onOpenFile renders a plain summary on an expandable row', () => {
    const view = render(
      <ToolRow {...rowProps} variant="write" title="Write" summary="作文.md" filePath="作文.md" />,
    )
    expect(view.container.querySelector('button')).toBeNull()
    const row = view.getByRole('button')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('non-file rows do not open anything when the summary is clicked', () => {
    const open = vi.fn()
    const view = render(<ToolRow {...rowProps} onOpenFile={open} />)
    fireEvent.click(view.getByText('List files'))
    expect(open).not.toHaveBeenCalled()
  })

  it('an error row shows the failure first line in the collapsed summary and the full text expanded', () => {
    const view = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" output={'boom\ndetail'} />,
    )
    expect(view.getByText('boom')).toBeTruthy()
    expect(view.queryByText('List files')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(/detail/)).toBeTruthy()
    expect(view.container.querySelector('[data-error]')).not.toBeNull()
  })

  it('an error row without an error summary keeps the args summary', () => {
    const view = render(<ToolRow {...rowProps} state="error" errorSummary={null} />)
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('renders summarySuffix outside the ellipsized summary span, and drops it on a failure line', () => {
    const view = render(<ToolRow {...rowProps} summarySuffix="+2" />)
    const summary = view.getByText('List files')
    const suffix = view.getByText('+2')
    // Separate spans: .summary truncates, the suffix must not travel inside it.
    expect(summary.contains(suffix)).toBe(false)
    view.unmount()
    // The failure line replaces the summary wholesale, so the suffix goes with it.
    const failed = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" summarySuffix="+2" />,
    )
    expect(failed.queryByText('+2')).toBeNull()
  })

  it('an error file row drops the open-file link (the summary is failure prose, not the path)', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow
        {...rowProps}
        variant="write" title="Write" state="error" errorSummary="cannot overwrite"
        filePath="src/a.ts" onOpenFile={open}
      />,
    )
    fireEvent.click(view.getByText('cannot overwrite'))
    expect(open).not.toHaveBeenCalled()
    // The failure line renders as plain text, not the underlined link button.
    expect(view.container.querySelector('[class*="fileLink"]')).toBeNull()
  })

  it('the expanded body carries a hover Inspect pill that fires the callback', () => {
    const inspect = vi.fn()
    const view = render(<ToolRow {...rowProps} inspect={inspect} />)
    // Collapsed: no pill.
    expect(view.queryByText('Inspect')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /Bash/ }))
    const pill = view.getByText('Inspect')
    fireEvent.click(pill)
    expect(inspect).toHaveBeenCalledTimes(1)
    // The pill click must not collapse the row (body is a .row sibling).
    expect(view.getByRole('button', { name: /Bash/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('no inspect callback, no pill', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByText('Inspect')).toBeNull()
  })

  it('the expanded card gutter-labels each section it carries (IN / OUT)', () => {
    const both = render(<ToolRow {...rowProps} output="result text" />)
    fireEvent.click(both.getByRole('button'))
    expect(both.getByText('IN')).toBeTruthy()
    expect(both.getByText('OUT')).toBeTruthy()
    expect(both.getByText('result text')).toBeTruthy()
    cleanup()
    const inputOnly = render(<ToolRow {...rowProps} />)
    fireEvent.click(inputOnly.getByRole('button'))
    expect(inputOnly.getByText('IN')).toBeTruthy()
    expect(inputOnly.queryByText('OUT')).toBeNull()
    cleanup()
    const outputOnly = render(<ToolRow {...rowProps} body={null} output="only out" />)
    fireEvent.click(outputOnly.getByRole('button'))
    expect(outputOnly.queryByText('IN')).toBeNull()
    expect(outputOnly.getByText('OUT')).toBeTruthy()
    expect(outputOnly.getByText('only out')).toBeTruthy()
  })
})

describe('GenericToolCard', () => {
  const props = (toolName: string, block: RunningToolCall | ToolResultNode): GenericToolCardProps => ({
    callId: 'c1', toolName, block, openFile: vi.fn(), t,
  })

  it('renders the classified variant row from the frozen slice', () => {
    const view = render(<GenericToolCard {...props('bash', result())} />)
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="bash"]')).not.toBeNull()
  })

  it('uses a neutral title for unknown tools without showing their raw inputs', () => {
    const view = render(
      <GenericToolCard {...props('unregistered_tool', running({ name: 'unregistered_tool', argsRaw: '{"secret":"token"}' }))} />,
    )
    expect(view.getByText('使用工具')).toBeTruthy()
    expect(view.queryByText(/token|unregistered_tool/)).toBeNull()
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
  })

  it.each(['__proto__', 'constructor', 'toString'])('renders inherited-name tool calls: %s', (name) => {
    const block = running({ name, argsRaw: JSON.stringify({ value: 'safe', display_description: '执行操作' }) })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText('使用工具')).toBeTruthy()
    expect(view.getByText('执行操作')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
  })

  it('renders returned images only after expanding and opens the original preview', async () => {
    const attachment: ImageAttachmentRef = {
      attachmentId: 'img-1' as never, mediaType: 'image/png', bytes: 4, width: 2, height: 2,
    }
    const loadImage = vi.fn(async () => 'blob:image')
    const view = render(
      <GenericToolCard
        callId="c1" toolName="browser_screenshot"
        block={result({
          call: { name: 'browser_screenshot', argsRaw: '{}' },
          content: [{ type: 'image', attachment: attachment as never } as never],
        })}
        openFile={vi.fn()} loadImage={loadImage} t={t}
      />,
    )
    expect(view.queryByRole('img', { name: '图片' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /截取网页画面/ }))
    const image = await view.findByRole('img', { name: '图片' })
    expect(loadImage).toHaveBeenCalledWith(attachment)
    fireEvent.click(image)
    expect(view.getByRole('dialog', { name: '原图预览' })).toBeTruthy()
    expect(view.getByRole('button', { name: '关闭原图预览' })).toBeTruthy()
  })

  it('renders edit with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('edit', running({
        name: 'edit',
        argsRaw: '{"file_path":"src/x.ts","old_string":"before","new_string":"after"}',
      }))} />,
    )
    expect(view.getByText('Edit')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="edit"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('renders write with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('write', running({
        name: 'write',
        argsRaw: '{"file_path":"src/x.ts","content":"hello"}',
      }))} />,
    )
    expect(view.getByText('Write')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="write"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('passes the owner inspect callback through to the expanded row pill', () => {
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props('bash', result())} inspect={inspect} />)
    fireEvent.click(view.getByRole('button', { name: /Bash/ }))
    fireEvent.click(view.getByText('Inspect'))
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('file-path summary click reaches openFile; bash summary does not', () => {
    const file = props('read', running({ name: 'read', argsRaw: '{"path":"src/x.ts"}' }))
    const fileView = render(<GenericToolCard {...file} />)
    fireEvent.click(fileView.getByText('src/x.ts'))
    expect(file.openFile).toHaveBeenCalledWith('src/x.ts')

    const bash = props('bash', result())
    const bashView = render(<GenericToolCard {...bash} />)
    fireEvent.click(bashView.getByText('List files'))
    expect(bash.openFile).not.toHaveBeenCalled()
  })
})
