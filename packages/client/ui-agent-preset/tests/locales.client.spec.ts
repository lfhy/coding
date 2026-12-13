/** 随包预设按 Web 语言展示，用户自定义预设保留文件文案。 */

import { describe, expect, it } from 'vitest'
import { en, presetDisplayText, zh } from '../src/client/locales.ts'

const translate = (bundle: typeof en) => (key: keyof typeof en): string => bundle[key]

describe('preset display copy', () => {
  it.each([
    ['standard', 'presetStandardName', 'presetStandardDescription'],
    ['chat', 'presetChatName', 'presetChatDescription'],
    ['minimal', 'presetMinimalName', 'presetMinimalDescription'],
    ['cordis', 'presetCordisName', 'presetCordisDescription'],
    ['codex', 'presetCodexName', 'presetCodexDescription'],
    ['reverse', 'presetReverseName', 'presetReverseDescription'],
    ['longrun', 'presetLongrunName', 'presetLongrunDescription'],
    ['ppt', 'presetPptName', 'presetPptDescription'],
    ['image', 'presetImageName', 'presetImageDescription'],
    ['notes', 'presetNotesName', 'presetNotesDescription'],
    ['terminal', 'presetTerminalName', 'presetTerminalDescription'],
    ['webclone', 'presetWebcloneName', 'presetWebcloneDescription'],
    ['video', 'presetVideoName', 'presetVideoDescription'],
  ] as const)('localizes the shipped %s preset in English and Chinese', (id, nameKey, descriptionKey) => {
    const preset = { id, trust: 'system' as const, name: 'file name', description: 'file description' }

    expect(presetDisplayText(preset, translate(en)))
      .toEqual({ name: en[nameKey], description: en[descriptionKey] })
    expect(presetDisplayText(preset, translate(zh)))
      .toEqual({ name: zh[nameKey], description: zh[descriptionKey] })
  })

  it('keeps file metadata for user and unknown system presets', () => {
    const fileCopy = { name: '我的标准', description: '团队自己的 preset。' }

    expect(presetDisplayText({ id: 'standard', trust: 'user', ...fileCopy }, translate(en)))
      .toEqual(fileCopy)
    expect(presetDisplayText({ id: 'deployment-extra', trust: 'system', ...fileCopy }, translate(en)))
      .toEqual(fileCopy)
    expect(presetDisplayText({ id: 'bare', trust: 'user' }, translate(en)))
      .toEqual({ name: 'bare' })
  })
})
