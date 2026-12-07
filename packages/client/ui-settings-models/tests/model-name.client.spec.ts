/** 模型显示名称的自动生成规则：按 ID 拆词、品牌词大写、版本号原样。 */

import { describe, expect, it } from 'vitest'
import { autoModelName } from '../src/client/model-editor-helpers.ts'

describe('模型显示名称', () => {
  it('把 ID 拆成可读的词', () => {
    expect(autoModelName('agnes-2.5-flash')).toBe('Agnes 2.5 Flash')
    expect(autoModelName('claude-opus-5')).toBe('Claude Opus 5')
    expect(autoModelName('deepseek-v4-flash')).toBe('DeepSeek V4 Flash')
    expect(autoModelName('codex-auto-review')).toBe('Codex Auto Review')
    expect(autoModelName('gemma_3_27b')).toBe('Gemma 3 27b')
  })

  it('品牌词按惯例大写', () => {
    expect(autoModelName('gpt-5.3-flash')).toBe('GPT 5.3 Flash')
    expect(autoModelName('kimi-k3')).toBe('Kimi K3')
    expect(autoModelName('glm-5')).toBe('GLM 5')
    expect(autoModelName('gemini-2.5-pro')).toBe('Gemini 2.5 Pro')
  })

  it('空 ID 没有名字', () => {
    expect(autoModelName('')).toBe('')
    expect(autoModelName('   ')).toBe('')
  })
})
