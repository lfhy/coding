/** Host 终端帧的校验：只接受封闭协议的四种帧。 */
import { describe, expect, it } from 'vitest'
import { parseTerminalServerFrame } from '../src/client/terminal-frame.ts'

const READY = {
  type: 'ready', pid: 12, shell: { name: 'bash', path: '/bin/bash' }, cwd: '/repo', cols: 80, rows: 24,
}

describe('terminal frames', () => {
  it('accepts each documented frame', () => {
    expect(parseTerminalServerFrame(JSON.stringify(READY))).toMatchObject({ type: 'ready', pid: 12 })
    expect(parseTerminalServerFrame(JSON.stringify({ type: 'output', data: 'hi' }))).toEqual({ type: 'output', data: 'hi' })
    expect(parseTerminalServerFrame(JSON.stringify({ type: 'exit', exitCode: 1, signal: null })))
      .toEqual({ type: 'exit', exitCode: 1, signal: null })
    expect(parseTerminalServerFrame(JSON.stringify({ type: 'error', code: 'terminal-failed', message: 'x' })))
      .toEqual({ type: 'error', code: 'terminal-failed', message: 'x' })
  })

  it('rejects non-JSON, unknown frames and stray fields', () => {
    expect(() => parseTerminalServerFrame(42)).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame('not json')).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify(null))).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ type: 'unknown' }))).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ type: 'output', data: 'x', extra: 1 })))
      .toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ ...READY, extra: true }))).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ ...READY, pid: 0 }))).toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ ...READY, shell: { name: 'bash' } })))
      .toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ type: 'error', code: 'other', message: 'x' })))
      .toThrow('invalid terminal frame')
    expect(() => parseTerminalServerFrame(JSON.stringify({ type: 'exit', exitCode: 1.5, signal: null })))
      .toThrow('invalid terminal frame')
  })
})
