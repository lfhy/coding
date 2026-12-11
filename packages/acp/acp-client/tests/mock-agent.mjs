/** 无网络的 ACP 进程，用标准输入输出模拟会话和边界错误。 */
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'

const mode = process.env.MOCK_MODE ?? ''
const sessionId = process.env.MOCK_SESSION_ID ?? 'remote-1'
let model = 'small'
let round = 0
let requestId = 900
const active = new Map()

const config = () => [{
  id: 'engine', name: '模型', category: 'model', type: 'select', currentValue: model,
  options: [{ group: 'group', name: '分组', options: [{ name: '小', value: 'small' }, { name: '大', value: 'large' }] }],
}]
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const answer = (id, result) => send({ id, result })
const update = (id, data) => send({ method: 'session/update', params: { sessionId: id, update: data } })
const text = value => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })

const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  const message = JSON.parse(line)
  if (!message.method) {
    const pending = active.get(message.id)
    if (!pending) return
    active.delete(message.id)
    process.stderr.write(`permission:${JSON.stringify(message.result)}\n`)
    if (mode !== 'permission-wait') {
      update(sessionId, text(JSON.stringify(message.result)))
      if (mode !== 'permission-late') answer(pending, { stopReason: 'end_turn' })
    }
    return
  }
  const { id, method, params } = message
  if (method === 'initialize') {
    if (mode === 'bad-json') { process.stdout.write('{bad-json sensitive\n'); return }
    if (mode === 'oversize') { process.stdout.write('密'.repeat(500)); return }
    answer(id, {
      protocolVersion: mode === 'version' ? 99 : 1,
      agentCapabilities: {
        loadSession: mode !== 'no-load' && mode !== 'resume-only',
        sessionCapabilities: mode === 'resume-only' ? { resume: {} } : {},
        promptCapabilities: { image: mode !== 'no-image' },
      },
      authMethods: [],
    })
  } else if (method === 'session/new') {
    update('other-session', text('wrong before creation'))
    update(sessionId, text('created'))
    if (mode === 'new-config-before' || mode === 'new-config-absent') {
      update(sessionId, { sessionUpdate: 'config_option_update', configOptions: config() })
      model = 'large'
    }
    if (mode === 'missing-session') answer(id, {})
    else if (mode === 'invalid-session') answer(id, { sessionId: '\n' })
    else if (mode === 'bad-config') answer(id, { sessionId, configOptions: [null] })
    else if (mode === 'new-config-absent') answer(id, { sessionId })
    else answer(id, { sessionId, configOptions: config() })
    if (mode === 'new-config-after') {
      model = 'large'
      update(sessionId, { sessionUpdate: 'config_option_update', configOptions: config() })
    }
  } else if (method === 'session/load') {
    update('other-session', text('wrong replay'))
    update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'replay' } })
    if (mode === 'load-config-before' || mode === 'load-config-absent') {
      update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions: config() })
      model = 'large'
    }
    answer(id, mode === 'load-null' ? null : mode === 'load-config-absent' ? {} : { configOptions: config() })
  } else if (method === 'session/resume') {
    answer(id, { configOptions: config() })
  } else if (method === 'session/set_config_option') {
    if (mode !== 'no-confirm') model = params.value
    answer(id, { configOptions: config() })
  } else if (method === 'session/prompt') {
    round++
    update('other-session', text('wrong update'))
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: '读取文件', status: 'pending' })
    update(sessionId, { sessionUpdate: 'plan', entries: [{ content: '检查', priority: 'high', status: 'pending' }] })
    update(sessionId, text(JSON.stringify({ round, prompt: params.prompt, model })))
    if (mode === 'config-update') {
      model = 'large'
      update(sessionId, { sessionUpdate: 'config_option_update', configOptions: config() })
      answer(id, { stopReason: 'end_turn' })
    } else if (mode === 'eof') {
      process.stdout.end()
      setInterval(() => {}, 1000)
    } else if (mode === 'hang') {
      // 持续等待取消，测试进程树回收。
    } else if (mode === 'tree') {
      const nested = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' })
      update(sessionId, text(`nested:${nested.pid}`))
    } else if (mode.startsWith('permission')) {
      const permissionId = requestId++
      active.set(permissionId, id)
      const permission = { id: permissionId, method: 'session/request_permission', params: {
        sessionId: mode === 'permission-wrong-session' ? 'other-session' : sessionId,
        toolCall: { toolCallId: 'tool-1', title: '测试' },
        options: [
          { optionId: 'always', kind: 'allow_always', name: '始终允许' },
          { optionId: 'once', kind: 'allow_once', name: '允许一次' },
          { optionId: 'reject', kind: 'reject_once', name: '拒绝一次' },
        ],
      } }
      if (mode === 'permission-late') answer(id, { stopReason: 'end_turn' })
      send(permission)
      if (mode === 'permission-duplicate') send(permission)
    } else answer(id, { stopReason: 'end_turn' })
  } else if (method === 'session/cancel') {
    process.stderr.write('cancel\n')
  }
})

if (mode === 'hang' || mode === 'permission-wait' || mode === 'tree') {
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1000)
}
