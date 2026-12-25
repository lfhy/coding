import { describe, expect, it } from 'vitest'
import { credentialRefFor, parseMcpJson, validateMcpServer } from '../src/index.ts'

describe('MCP JSON importer', () => {
  it('normalizes stdio and Streamable HTTP servers and extracts secrets', () => {
    const result = parseMcpJson(JSON.stringify({ mcpServers: {
      github: { command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: 'secret' } },
      docs: { url: 'https://docs.example.test/mcp', headers: { Authorization: 'Bearer secret' } },
    } }))
    expect(result.servers).toMatchObject([
      { name: 'github', transport: 'stdio', command: 'npx', env: { GITHUB_TOKEN: credentialRefFor('github', 'env', 'GITHUB_TOKEN') } },
      { name: 'docs', transport: 'streamable-http', url: 'https://docs.example.test/mcp', headers: { Authorization: credentialRefFor('docs', 'header', 'Authorization') } },
    ])
    expect(result.secrets).toEqual(expect.arrayContaining([
      { ref: credentialRefFor('github', 'env', 'GITHUB_TOKEN'), value: 'secret' },
      { ref: credentialRefFor('docs', 'header', 'Authorization'), value: 'Bearer secret' },
    ]))
  })

  it('rejects missing transport fields and unsafe URLs', () => {
    expect(() => parseMcpJson({ mcpServers: { broken: {} } })).toThrow(/command is required/)
    expect(() =>{  validateMcpServer({ name: 'docs', enabled: true, transport: 'streamable-http', url: 'https://u:p@example.test/mcp' }) }).toThrow(/credentials/)
  })
})
