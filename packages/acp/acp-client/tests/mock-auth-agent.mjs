/** 无网络认证 Agent，协议顺序由独立进程检查。 */
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'

const mode = process.env.MOCK_AUTH_MODE ?? 'required'
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const answer = (id, result) => send({ id, result })
const reject = id => send({ id, error: { code: -32000, message: 'fixture-secret' } })
const methods = [
  { id: 'primary', name: '首选认证' },
  { id: 'secondary', name: '备选认证', _meta: { scenario: 'test' } },
]
let authenticated = false

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') {
    let authMethods = mode === 'duplicate' ? [methods[0], methods[0]]
      : mode === 'optional-malformed' ? [{ id: 'broken' }]
        : mode === 'malformed' ? [methods[0], { id: 'broken' }]
          : mode === 'bad-type' ? [{ id: 'primary', name: '认证', type: 'unknown' }]
            : mode === 'invalid-env' ? [{ id: 'primary', name: '认证', type: 'env_var', vars: 'invalid' }]
              : mode === 'dropped' ? [{ ...methods[0], unrecognized: 'data' }]
                : mode === 'valid-env' ? [{ id: 'env', name: '环境', type: 'env_var', vars: [{ name: 'EXAMPLE' }] }]
                  : methods
    if (mode === 'codex') {
      authMethods = [{ id: 'api-key', name: 'API Key', _meta: { 'api-key': { provider: 'openai' } } }]
      if (params.clientCapabilities.auth?._meta?.gateway === true) {
        authMethods.push({
          id: 'gateway', name: 'Custom model gateway', _meta: { gateway: { protocol: 'openai', restartRequired: 'false' } },
        })
      }
    }
    if (mode === 'opencode') {
      const login = { id: 'opencode-login', name: 'Login with opencode' }
      if (params.clientCapabilities._meta?.['terminal-auth'] === true) {
        login._meta = { 'terminal-auth': { command: 'opencode', args: ['auth', 'login'], label: 'OpenCode Login' } }
      }
      authMethods = [login]
    }
    answer(id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods })
  } else if (method === 'authenticate') {
    process.stderr.write('auth-start\n')
    if (mode === 'hang-tree') {
      const nested = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' })
      process.stderr.write(`nested-start:${nested.pid}\n`)
      return
    }
    if (mode === 'auth-eof') { process.stdout.end(); return }
    if (mode === 'hang') return
    if (mode === 'error') { reject(id); return }
    if (mode === 'bad-null') { answer(id, null); return }
    if (mode === 'bad-boolean') { answer(id, true); return }
    if (mode === 'bad-meta') { answer(id, { _meta: 'fixture-secret' }); return }
    if (mode === 'bad-extra') { answer(id, { error: 'fixture-secret' }); return }
    const valid = mode === 'codex'
      ? (params.methodId === 'api-key' && params._meta?.['api-key']?.apiKey === 'fixture-secret')
        || (params.methodId === 'gateway' && params._meta?.gateway?.headers?.authorization === 'fixture-secret')
      : mode === 'opencode' ? params.methodId === 'opencode-login'
        : params.methodId === 'secondary' && params._meta?.token === 'fixture-secret'
    if (!valid) { reject(id); return }
    authenticated = true
    answer(id, mode === 'codex' || mode === 'opencode' || mode === 'empty' ? {} : { _meta: { accepted: true } })
  } else if (method === 'session/new' || method === 'session/load') {
    if (mode !== 'optional' && mode !== 'optional-malformed' && mode !== 'valid-env' && !authenticated) { reject(id); return }
    const result = method === 'session/new' ? { sessionId: authenticated ? 'authenticated' : 'no-auth' } : {}
    answer(id, result)
  } else if (method === 'test/eof' && mode === 'selector-eof') process.stdout.end()
})

if (mode === 'hang' || mode === 'hang-tree' || mode === 'auth-eof' || mode === 'selector-eof') {
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1000)
}
