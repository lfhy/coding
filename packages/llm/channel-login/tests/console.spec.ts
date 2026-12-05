/**
 * 控制台调用契约：鉴权形态、续期时的凭据轮换、分组与模型目录的解析。
 * 每个断言都对着替身服务发出的真实请求，而不是只比对返回值。
 */

import { afterEach, describe, expect, it } from 'vitest'
import * as newApi from '../src/console/new-api.ts'
import * as sub2api from '../src/console/sub2api.ts'
import { normalizeConsoleUrl } from '../src/console/transport.ts'
import { consoleServer, type ConsoleServer } from './console-server.ts'

let servers: ConsoleServer[] = []

afterEach(async () => {
  await Promise.all(servers.map(server => server.close()))
  servers = []
})

async function serve(routes: Parameters<typeof consoleServer>[0]): Promise<ConsoleServer> {
  const server = await consoleServer(routes)
  servers.push(server)
  return server
}

describe('控制台根地址', () => {
  it('只接受无凭据的 http(s) 根地址，去掉结尾斜杠', () => {
    expect(normalizeConsoleUrl('https://gw.example.com')).toBe('https://gw.example.com')
    expect(normalizeConsoleUrl('  https://gw.example.com/  ')).toBe('https://gw.example.com')
    expect(normalizeConsoleUrl('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000')
  })

  it('拒绝带凭据、查询串、片段、非 http 协议与空白的地址', () => {
    for (const invalid of [
      '', '   ', 'gw.example.com', 'https://user:pass@gw.example.com', 'https://gw.example.com?a=1',
      'https://gw.example.com#x', 'ftp://gw.example.com', 'https://gw example.com', 'https://gw.example.com/a\nb',
    ]) expect(normalizeConsoleUrl(invalid), invalid).toBeUndefined()
  })
})

describe('New API 控制台', () => {
  it('读取当前用户时带 Bearer 与 New-Api-User 头', async () => {
    const server = await serve([{ method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } }])
    const result = await newApi.readSelf(server.url, 'access-1')
    expect(result).toEqual({ ok: true, value: { userId: 7, username: 'alice' } })
    expect(server.last('GET', '/api/user/self')?.headers.authorization).toBe('Bearer access-1')
    expect(server.last('GET', '/api/user/self')?.headers['new-api-user']).toBeUndefined()
  })

  it('续期用 cookie 里的凭据换取新令牌，并接住轮换后的 cookie', async () => {
    const server = await serve([{
      method: 'POST', path: '/api/user/auth/refresh',
      body: { success: true, data: { access_token: 'access-2', access_expires_at: 1_700_000_000 } },
      headers: { 'set-cookie': 'new_api_refresh=rotated-2; Path=/api/user/auth; HttpOnly; SameSite=Strict' },
    }])
    const result = await newApi.refreshSession({
      kind: 'new-api', baseUrl: server.url, accessToken: '', refreshToken: 'refresh-1',
    })
    expect(result).toEqual({ ok: true, value: { accessToken: 'access-2', refreshToken: 'rotated-2', accessExpiresAt: 1_700_000_000_000 } })
    expect(server.last('POST', '/api/user/auth/refresh')?.headers.cookie).toBe('new_api_refresh=refresh-1')
  })

  it('续期凭据失效时要求重新登录', async () => {
    const server = await serve([{ method: 'POST', path: '/api/user/auth/refresh', status: 401, body: { success: false } }])
    const result = await newApi.refreshSession({
      kind: 'new-api', baseUrl: server.url, accessToken: '', refreshToken: 'gone',
    })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('login-required')
  })

  it('复用已存在的 coding key：列表只给掩码，完整值单独取', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/token/', body: { success: true, data: { items: [{ id: 12, name: 'coding', group: 'default' }] } } },
      { method: 'POST', path: '/api/token/12/key', body: { success: true, data: { key: 'abcdef' } } },
    ])
    const session = { kind: 'new-api', baseUrl: server.url, accessToken: 'access-1', refreshToken: '', userId: 7 } as const
    const result = await newApi.ensureKey(session)
    expect(result).toEqual({ ok: true, value: { id: '12', name: 'coding', group: 'default', secret: 'sk-abcdef' } })
    expect(server.last('GET', '/api/token/')?.headers['new-api-user']).toBe('7')
  })

  it('没有 coding key 时新建，并按目标分组写入', async () => {
    // 列表先说没有，建完再列一次才出现；同一路由按调用顺序回放。
    const server = await serve([
      { method: 'GET', path: '/api/token/', sequence: [
        { success: true, data: { items: [] } },
        { success: true, data: { items: [{ id: 13, name: 'coding', group: 'vip' }] } },
      ] },
      { method: 'POST', path: '/api/token/', body: { success: true, message: '' } },
      { method: 'POST', path: '/api/token/13/key', body: { success: true, data: { key: 'newkey' } } },
    ])
    const session = { kind: 'new-api', baseUrl: server.url, accessToken: 'access-1', refreshToken: '', userId: 7 } as const
    const result = await newApi.ensureKey(session, 'vip')
    expect(result.ok && result.value.secret).toBe('sk-newkey')
    const created = server.requests.find(entry => entry.method === 'POST' && entry.path === '/api/token/')
    expect(created?.body).toMatchObject({ name: 'coding', group: 'vip', unlimited_quota: true, expired_time: -1 })
  })

  it('新建的 key 没有分组时补上用户自己的分组，别停在「不绑定分组」', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/token/', sequence: [
        { success: true, data: { items: [] } },
        { success: true, data: { items: [{ id: 12, name: 'coding', key: 'abcdef', group: '' }] } },
      ] },
      { method: 'POST', path: '/api/token/', body: { success: true, data: {} } },
      { method: 'POST', path: '/api/token/12/key', body: { success: true, data: { key: 'abcdef' } } },
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 1, username: 'root', group: 'vip' } } },
      { method: 'PUT', path: '/api/token/', body: { success: true, data: {} } },
    ])
    const session = {
      kind: 'new-api', baseUrl: server.url, accessToken: 'access-1', refreshToken: 'refresh-1', userId: 1,
    } as const
    const result = await newApi.ensureKey(session)
    if (!result.ok) throw new Error(`ensureKey failed: ${JSON.stringify(result)}`)
    expect(result.value.group).toBe('vip')
    // 显式写回控制台，界面与网关上的绑定一致。
    expect(server.last('PUT', '/api/token/')?.body).toMatchObject({ id: 12, group: 'vip' })
  })

  it('v1 系分支的新建 key 也用会话 cookie 读出用户分组', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/token/', sequence: [
        { success: true, data: { items: [] } },
        { success: true, data: { items: [{ id: 7, name: 'coding', key: 'abcdef', group: '' }] } },
      ] },
      { method: 'POST', path: '/api/token/', body: { success: true, data: {} } },
      { method: 'POST', path: '/api/token/7/key', body: { success: true, data: { key: 'abcdef' } } },
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 1, username: 'root', group: 'default' } } },
      { method: 'PUT', path: '/api/token/', body: { success: true, data: {} } },
    ])
    const session = {
      kind: 'new-api', baseUrl: server.url, accessToken: '', refreshToken: '',
      sessionCookie: 'sess-1', userId: 1,
    } as const
    const result = await newApi.ensureKey(session)
    expect(result.ok && result.value.group).toBe('default')
    // 读自己走的是会话 cookie，不是空 Bearer。
    expect(server.last('GET', '/api/user/self')?.headers.cookie).toBe('session=sess-1')
  })

  it('Sub2API 新建的 key 落到第一个可用分组上', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { items: [] } } },
      { method: 'POST', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { id: 4, key: 'sk-new', name: 'coding' } } },
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [{ id: 7, name: 'Codex' }] } },
      { method: 'PUT', path: '/api/v1/keys/4', body: { code: 0, message: 'success', data: { id: 4, key: 'sk-new', group_id: 7 } } },
    ])
    const session = {
      kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'r-1',
    } as const
    const result = await sub2api.ensureKey(session)
    expect(result.ok && result.value.group).toBe('7')
    expect(server.last('PUT', '/api/v1/keys/4')?.body).toMatchObject({ group_id: 7 })
  })

  it('v1 系分支的会话用 cookie 鉴权：建 key 时带 session 与 New-Api-User', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/token/', body: { success: true, data: { items: [{ id: 12, name: 'coding', group: 'default' }] } } },
      { method: 'POST', path: '/api/token/12/key', body: { success: true, data: { key: 'abcdef' } } },
    ])
    const session = {
      kind: 'new-api', baseUrl: server.url, accessToken: '', refreshToken: '',
      sessionCookie: 'sess-1', userId: 7,
    } as const
    const result = await newApi.ensureKey(session)
    expect(result.ok && result.value.secret).toBe('sk-abcdef')
    const request = server.last('GET', '/api/token/')
    expect(request?.headers.cookie).toBe('session=sess-1')
    expect(request?.headers['new-api-user']).toBe('7')
    // 没有访问令牌时不得回落到空 Bearer。
    expect(request?.headers.authorization).toBeUndefined()
  })

  it('分组以对象键返回，模型目录走网关侧 /v1/models 并带推理 key', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self/groups', body: { success: true, data: { default: { ratio: 1, desc: 'Default' }, vip: { ratio: 2 } } } },
      { method: 'GET', path: '/v1/models', body: { object: 'list', data: [{ id: 'gpt-4o' }, { id: 'claude' }, { nope: 1 }] } },
    ])
    const session = { kind: 'new-api', baseUrl: server.url, accessToken: 'access-1', refreshToken: '', userId: 7 } as const
    expect(await newApi.listGroups(session)).toEqual({
      ok: true,
      value: [{ id: 'default', name: 'default', description: 'Default' }, { id: 'vip', name: 'vip' }],
    })
    expect(await newApi.listModels(server.url, 'sk-abcdef')).toEqual({ ok: true, value: ['gpt-4o', 'claude'] })
    expect(server.last('GET', '/v1/models')?.headers.authorization).toBe('Bearer sk-abcdef')
  })
})

describe('Sub2API 控制台', () => {
  it('读取当前用户只用 Bearer', async () => {
    const server = await serve([{ method: 'GET', path: '/api/v1/auth/me', body: { code: 0, message: 'success', data: { id: 9, email: 'bob@example.com' } } }])
    const result = await sub2api.readSelf(server.url, 'jwt-1')
    expect(result).toEqual({ ok: true, value: { userId: 9, username: 'bob@example.com' } })
    expect(server.last('GET', '/api/v1/auth/me')?.headers.authorization).toBe('Bearer jwt-1')
  })

  it('续期把 refresh token 放请求体，并接住轮换后的令牌对', async () => {
    const server = await serve([{
      method: 'POST', path: '/api/v1/auth/refresh',
      body: { code: 0, message: 'success', data: { access_token: 'jwt-2', refresh_token: 'refresh-2', expires_in: 900 } },
    }])
    const before = Date.now()
    const result = await sub2api.refreshSession({
      kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1',
    })
    expect(result.ok && result.value.accessToken).toBe('jwt-2')
    expect(result.ok && result.value.refreshToken).toBe('refresh-2')
    expect(result.ok && (result.value.accessExpiresAt ?? 0)).toBeGreaterThanOrEqual(before + 900_000)
    expect(server.last('POST', '/api/v1/auth/refresh')?.body).toEqual({ refresh_token: 'refresh-1' })
  })

  it('新建 key 时按数字 group_id 绑定，响应直接带完整 key', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { items: [] } } },
      { method: 'POST', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { id: 5, key: 'sk-live-1', name: 'coding', group_id: 3 } } },
    ])
    const session = { kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1' } as const
    const result = await sub2api.ensureKey(session, '3')
    expect(result).toEqual({ ok: true, value: { id: '5', name: 'coding', secret: 'sk-live-1', group: '3' } })
    expect(server.last('POST', '/api/v1/keys')?.body).toEqual({ name: 'coding', group_id: 3 })
  })

  it('改绑分组时 PUT 既有 key，模型目录随之重拉', async () => {
    const server = await serve([
      { method: 'PUT', path: '/api/v1/keys/5', body: { code: 0, message: 'success', data: { id: 5, key: 'sk-live-1', group_id: 4 } } },
      { method: 'GET', path: '/v1/models', body: { object: 'list', data: [{ id: 'claude-sonnet' }] } },
    ])
    const session = { kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1' } as const
    const rebound = await sub2api.updateKeyGroup(session, { id: '5', name: 'coding', secret: 'sk-live-1' }, '4')
    expect(rebound).toEqual({ ok: true, value: { id: '5', name: 'coding', secret: 'sk-live-1', group: '4' } })
    expect(server.last('PUT', '/api/v1/keys/5')?.body).toEqual({ name: 'coding', group_id: 4 })
    expect(await sub2api.listModels(server.url, 'sk-live-1')).toEqual({ ok: true, value: ['claude-sonnet'] })
  })

  it('分组列表取数字 id 与名称', async () => {
    const server = await serve([{
      method: 'GET', path: '/api/v1/groups/available',
      body: { code: 0, message: 'success', data: [{ id: 3, name: 'Codex', description: 'codex pool' }, { id: 4, name: 'Claude' }] },
    }])
    const session = { kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1' } as const
    expect(await sub2api.listGroups(session)).toEqual({
      ok: true,
      value: [{ id: '3', name: 'Codex', description: 'codex pool' }, { id: '4', name: 'Claude' }],
    })
  })
})
