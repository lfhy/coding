/** 无凭据的 Codex 和 OpenCode ACP 对端，返回真正经 stdio 收到的模型、远端线程和本进程的轮次。 */
import { createInterface } from 'node:readline'

const write = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
let sessionId
const opencode = process.env.MOCK_PROGRAM === 'opencode'
let model = opencode ? 'local/first' : 'first'
let turn = 0
let permission
const config = () => [{
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
  options: opencode ? [{ name: 'Local/First', value: 'local/first' }, { name: 'Local/Second', value: 'local/second' }]
    : [{ name: 'First', value: 'first' }, { name: 'Second', value: 'second' }],
}]
const notify = update => write({ method: 'session/update', params: { sessionId, update } })
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  const answer = result => write({ id, result })
  if (id === 'approval' && permission !== undefined) {
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result.outcome.optionId ?? 'cancelled' } })
    write({ id: permission, result: { stopReason: 'end_turn' } })
    permission = undefined
  } else if (method === 'initialize') answer({
    protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: !opencode } },
  })
  else if (method === 'session/new' || method === 'session/load') {
    sessionId = params.sessionId ?? process.env.MOCK_NEW_THREAD
    if (method === 'session/load') {
      notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '历史回放不应重复显示' } })
    }
    answer({ ...method === 'session/new' ? { sessionId } : {}, configOptions: config() })
  } else if (method === 'session/set_config_option' && params.configId === 'model') {
    model = params.value
    answer({ configOptions: config() })
  } else if (method === 'session/prompt' && params.sessionId === sessionId) {
    if (params.prompt[0].text === '审批') {
      permission = id
      write({ id: 'approval', method: 'session/request_permission', params: {
        sessionId, toolCall: { toolCallId: 'action', title: '编辑文档' },
        options: [
          { kind: 'allow_always', name: '始终允许', optionId: 'always' },
          { kind: 'allow_once', name: '仅本次', optionId: 'once' },
          { kind: 'reject_once', name: '拒绝', optionId: 'reject' },
        ],
      } })
      continue
    }
    notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })
    notify({ sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: '查看文档', status: 'completed' })
    notify({ sessionUpdate: 'agent_message_chunk', content: {
      type: 'text', text: [sessionId, model, ++turn, params.prompt[0].text].join(' / '),
    } })
    answer({ stopReason: 'end_turn' })
  } else throw new Error('未预期的 ACP 调用')
}
