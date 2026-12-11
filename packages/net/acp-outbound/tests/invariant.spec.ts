/** 不变量伴随插件把包名、安装器和释放函数交给注册表。 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/invariant.ts'

describe('ACP 出站不变量伴随插件', () => {
  it('注册包所有权并返回原释放函数', async () => {
    const dispose = vi.fn()
    const register = vi.fn((_packageName: string, installer: InvariantInstaller) => {
      const fail = (message: string): never => { throw new Error(message) }
      expect(installer({} as Context, fail)).toBeUndefined()
      return dispose
    })
    const ctx = { invariants: { register } } as unknown as Context
    expect(name).toBe('acp-outbound-invariant')
    expect(inject).toEqual(['invariants'])
    const result = await apply(ctx)
    expect(register).toHaveBeenCalledWith('coding-acp-outbound', expect.any(Function))
    expect(result).toBe(dispose)
    result()
    expect(dispose).toHaveBeenCalledOnce()
  })
})
