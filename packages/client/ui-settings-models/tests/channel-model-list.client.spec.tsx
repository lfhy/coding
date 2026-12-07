// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { ModelListEditor, modelCapabilities, modelFamily } from '../src/client/ModelListEditor.tsx'
import type { ModelDraft } from '../src/client/ModelListEditor.tsx'
import { autoModelName, validateModels } from '../src/client/model-editor-helpers.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const piModel = { modalityKey: 'input', reasoningShape: 'map',
  reasoningLevels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] } as const
const deepseekModel = { modalityKey: 'inputModalities', reasoningShape: 'array',
  reasoningLevels: ['off', 'low', 'high', 'max'] } as const

function mount(settingsNs = 'llm-pi-ai', reasoningDisabled = false) {
  const onChange = vi.fn()
  const discoverModels = vi.fn(async () => ({ result: { ok: true, value: { models: [
    { id: 'agnes-2.5-flash' }, { id: 'agnes-2.5-pro' }, { id: 'ag-1.0' },
    { id: 'kimi-k3', name: '服务端指定名称' }, { id: 'kimi-k3-pro' },
  ] } } }))
  render(<ModelListEditor models={[]} onChange={onChange} modelSchema={settingsNs === 'llm-deepseek' ? deepseekModel : piModel} probe={{ settingsNs, provider: 'test' }}
    api={{ llm: { discoverModels } } as never} t={key => en[key]} disabled={false}
    reasoningDisabled={reasoningDisabled} providerName="HaiChat" />)
  return { onChange, discoverModels }
}

function mountStateful(initial: ModelDraft[] = [], settingsNs = 'llm-pi-ai') {
  const discoverModels = vi.fn(async () => ({ result: { ok: true, value: { models: [
    { id: 'agnes-2.5-flash' }, { id: 'agnes-2.5-pro' }, { id: 'ag-1.0' },
    { id: 'kimi-k3', name: '服务端指定名称' }, { id: 'kimi-k3-pro' },
  ] } } }))
  const onChange = vi.fn()
  function Fixture() {
    const [models, setModels] = useState<ModelDraft[]>(initial)
    return <ModelListEditor models={models} onChange={(next) => { onChange(next); setModels(next) }}
      modelSchema={settingsNs === 'llm-deepseek' ? deepseekModel : piModel} probe={{ settingsNs, provider: 'test' }} api={{ llm: { discoverModels } } as never}
      t={key => en[key]} disabled={false} providerName="HaiChat" />
  }
  render(<Fixture />)
  return { onChange }
}

function reasoningTrigger(card: HTMLElement): HTMLButtonElement {
  return within(card).getByRole<HTMLButtonElement>('button', {
    name: name => name.startsWith(`${en.reasoningLevels}: `),
  })
}

/** 通过共享协议菜单选择一项；菜单项名称就是用户可见的格式名称。 */
function selectProtocol(scope: HTMLElement, option: string): void {
  fireEvent.click(within(scope).getByRole('button', { name: en.modelApi }))
  fireEvent.click(within(scope).getByRole('menuitem', { name: option }))
}

describe('channel model catalog', () => {
  it('keeps protocol inheritance separate from the channel and drafts only explicit model overrides', () => {
    const onChange = vi.fn()
    const model = { id: 'gpt.any', name: 'Example', privateField: 'kept' }
    function Fixture() {
      const [models, setModels] = useState<ModelDraft[]>([model])
      return <ModelListEditor models={models} onChange={(next) => { onChange(next); setModels(next) }}
        modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'gateway' }}
        protocols={['openai-completions', 'openai-responses', 'anthropic-messages']}
        channelProtocol="openai-completions" api={{ llm: {} } as never}
        t={key => en[key]} disabled={false} />
    }
    render(<Fixture />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const dialog = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const protocol = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.modelApi })
    expect(protocol.textContent).toBe('Use channel format (OpenAI Chat Completions)')
    fireEvent.click(protocol)
    expect(within(dialog).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Use channel format (OpenAI Chat Completions)',
      'OpenAI Chat Completions',
      'OpenAI Responses',
      'Anthropic Messages',
    ])
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Use channel format (OpenAI Chat Completions)' }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const cancelled = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    selectProtocol(cancelled, 'OpenAI Responses')
    fireEvent.click(within(cancelled).getByRole('button', { name: en.cancel }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const changed = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    selectProtocol(changed, 'Anthropic Messages')
    fireEvent.click(within(changed).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenLastCalledWith([{ ...model, api: 'anthropic-messages' }])
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const restored = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    selectProtocol(restored, 'Use channel format (OpenAI Chat Completions)')
    fireEvent.click(within(restored).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenLastCalledWith([model])
  })

  it('keeps endpoint import available when showing an adapter-owned catalog', () => {
    render(<ModelListEditor models={[{ id: 'catalog' }]} onChange={vi.fn()} catalogOnly
      modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }} api={{ llm: {} } as never}
      t={key => en[key]} disabled={false} />)
    const fetch = screen.getByRole<HTMLButtonElement>('button', { name: en.fetchModels })
    expect(fetch.disabled).toBe(false)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.addModel }).disabled).toBe(true)
  })

  it('stages model mode independently, retaining an unavailable saved mode until cleared', () => {
    const onChange = vi.fn()
    const onPresetChange = vi.fn()
    const saved = 'removed-preset'
    render(<ModelListEditor models={[{ id: 'm' }]} onChange={onChange}
      modelSchema={deepseekModel} probe={{ settingsNs: 'llm-deepseek', provider: 'deepseek-official' }}
      api={{ llm: {} } as never} t={key => en[key]} disabled={false}
      presets={[{ id: 'standard', name: 'Standard', isDefault: true },
        { id: 'minimal', name: 'Minimal', isDefault: false }]}
      presetForModel={() => saved} onPresetChange={onPresetChange} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const mode = screen.getByRole<HTMLSelectElement>('combobox', { name: en.modelDefaultPreset })
    expect(mode.value).toBe(saved)
    expect(within(mode).getByRole('option', { name: `${saved} (${en.modelPresetUnavailable})` })).toBeTruthy()
    fireEvent.change(mode, { target: { value: 'minimal' } })
    fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })).getByRole('button', { name: en.cancel }))
    expect(onPresetChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    fireEvent.change(screen.getByRole('combobox', { name: en.modelDefaultPreset }), { target: { value: '' } })
    fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })).getByRole('button', { name: en.save }))
    expect(onPresetChange).toHaveBeenCalledWith('m', undefined)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports a failed mode roster without losing the saved mode or its clear action', () => {
    const onPresetChange = vi.fn()
    render(<ModelListEditor models={[{ id: 'm' }]} onChange={vi.fn()}
      modelSchema={deepseekModel} probe={{ settingsNs: 'llm-deepseek', provider: 'deepseek-official' }}
      api={{ llm: {} } as never} t={key => en[key]} disabled={false}
      presets={[]} presetsError="roster offline" presetForModel={() => 'removed-preset'}
      onPresetChange={onPresetChange} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const dialog = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(within(dialog).getByRole('alert').textContent).toContain(en.modelPresetListFailed)
    expect(within(dialog).getByRole('alert').textContent).toContain('roster offline')
    const mode = within(dialog).getByRole<HTMLSelectElement>('combobox', { name: en.modelDefaultPreset })
    expect(mode.value).toBe('removed-preset')
    expect([...mode.options].map(option => option.value)).toEqual(['', 'removed-preset'])
    expect(mode.options[1]?.textContent).toContain(en.modelPresetUnverified)
    fireEvent.change(mode, { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.save }))
    expect(onPresetChange).toHaveBeenCalledWith('m', undefined)
  })
  it('does not describe an inherited provider catalog as an empty model directory', () => {
    render(<ModelListEditor models={[]} overridden={false} onChange={vi.fn()}
      modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'test' }} api={{ llm: {} } as never}
      t={key => en[key]} disabled={false} />)
    expect(screen.getByText(en.modelsInherited)).toBeTruthy()
    expect(screen.queryByText(en.modelsEmpty)).toBeNull()
  })

  it('shows row-level vision and reasoning facts without opening capacities or guessing absent metadata', () => {
    expect(modelCapabilities({ id: 'known', input: ['text', 'image'], reasoningEfforts: { off: null, high: 'high' } }, piModel))
      .toEqual({ vision: 'supported', reasoning: 'supported' })
    expect(modelCapabilities({ id: 'missing' }, piModel)).toEqual({ vision: 'unknown', reasoning: 'unknown' })
    expect(modelCapabilities({ id: 'inherited' }, deepseekModel, ['off', 'high']))
      .toEqual({ vision: 'unknown', reasoning: 'supported' })
    const onChange = vi.fn()
    render(<ModelListEditor models={[
      { id: 'known', input: ['text', 'image'], reasoningEfforts: { off: null, high: 'high' } },
      { id: 'missing' },
      { id: 'unsupported', input: ['text'], reasoningEfforts: false },
    ]} onChange={onChange} modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'test' }}
    api={{ llm: {} } as never} t={key => en[key]} disabled={false} />)
    const table = screen.getAllByRole('region', { name: en.models }).find(node => node.hasAttribute('tabindex'))
    expect(table).toBeDefined()
    expect(table?.getAttribute('tabindex')).toBe('0')
    expect(table?.textContent).toContain(en.modelVisionColumn)
    expect(table?.textContent).toContain(en.modelReasoningColumn)
    for (const label of [
      en.visionSupport, en.reasoningSupport, en.visionUnspecified, en.reasoningUnspecified,
      en.visionUnsupported, en.reasoningUnsupported,
    ]) {
      const status = screen.getByRole('img', { name: label })
      expect(status.getAttribute('title')).toBe(label)
    }
    expect(screen.getByRole('img', { name: en.visionUnspecified }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('img', { name: en.reasoningUnsupported }).querySelector('svg')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    const settings = screen.getByRole('button', { name: `${en.modelAdvanced} 1` })
    expect(settings.getAttribute('aria-expanded')).toBe('false')
    expect(settings.getAttribute('aria-haspopup')).toBe('dialog')
    const row = settings.parentElement
    const entries = [...(row?.parentElement?.parentElement?.children ?? [])]
    expect(entries).toHaveLength(3)
    fireEvent.click(settings)
    expect(settings.getAttribute('aria-expanded')).toBe('true')
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(card.getAttribute('aria-modal')).toBe('true')
    expect(card.parentElement?.getAttribute('role')).toBe('presentation')
    expect(card.parentElement?.parentElement).toBe(document.body)
    expect(table?.contains(card)).toBe(false)
    expect(settings.parentElement).toBe(row)
    expect([...row!.parentElement!.parentElement!.children]).toEqual(entries)
    expect(within(card).getByRole('button', { name: en.visionSupport }).getAttribute('aria-pressed')).toBe('true')
    expect(within(card).getByRole('button', { name: en.reasoningSupport }).getAttribute('aria-pressed')).toBe('true')
    expect(within(card).getByRole('textbox', { name: `${en.modelContextWindow} 1` })).toBeTruthy()
    expect(within(card).getByRole('button', { name: en.save })).toBeTruthy()
    expect(within(card).getByRole('button', { name: en.cancel })).toBeTruthy()
  })

  it('centers the independent model modal outside the owning settings dialog without adding a table row', () => {
    render(<div role="dialog" aria-modal="true" aria-label="Settings fixture">
      <ModelListEditor models={[{ id: 'owned' }]} onChange={vi.fn()}
        modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'test' }} api={{ llm: {} } as never}
        t={key => en[key]} disabled={false} />
    </div>)
    const owner = screen.getByRole('dialog', { name: 'Settings fixture' })
    const table = within(owner).getAllByRole('region', { name: en.models }).find(node => node.hasAttribute('tabindex'))
    const trigger = within(owner).getByRole('button', { name: `${en.modelAdvanced} 1` })
    const row = trigger.parentElement
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(card.getAttribute('aria-modal')).toBe('true')
    expect(owner.contains(card)).toBe(false)
    expect(card.parentElement?.parentElement).toBe(document.body)
    expect(table?.contains(card)).toBe(false)
    expect(trigger.parentElement).toBe(row)
    expect(row?.parentElement?.children).toHaveLength(1)
    expect(within(card).getByRole('button', { name: en.cancel })).toBeTruthy()
    expect(within(card).getByRole('button', { name: en.save })).toBeTruthy()
  })

  it('gates reasoning levels behind the master toggle and preserves multiple pi-ai levels after reopening', () => {
    const { onChange } = mountStateful([{ id: 'first', reasoningEfforts: { off: null, low: 'low', high: 'high' } }])
    const trigger = screen.getByRole('button', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(trigger)
    let card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const reasoning = within(card).getByRole('button', { name: en.reasoningSupport })
    expect(reasoning.getAttribute('aria-pressed')).toBe('true')
    const levels = reasoningTrigger(card)
    expect(levels.getAttribute('aria-expanded')).toBe('false')
    expect(levels.textContent).toContain('low')
    fireEvent.click(levels)
    const menu = screen.getByRole('menu')
    expect(card.contains(menu)).toBe(true)
    expect(menu.parentElement).toBe(card)
    expect(within(menu).getByRole('menuitemcheckbox', { name: en.reasoningNone }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'low' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemcheckbox', { name: /^high$/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'max' }))
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'low' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'max' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'low' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-pressed')).toBe('true')
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ id: 'first', reasoningEfforts: { off: null, high: 'high', max: 'max' } }])
    fireEvent.click(trigger)
    card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(reasoningTrigger(card))
    expect(screen.getByRole('menuitemcheckbox', { name: 'low' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('menuitemcheckbox', { name: /^high$/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('menuitemcheckbox', { name: 'max' }).getAttribute('aria-checked')).toBe('true')
  })

  it('offers every pi-ai reasoning level and preserves unrelated provider wire values when one changes', () => {
    const initial = { off: 'native-none', minimal: 'native-brief', medium: 'native-balanced', xhigh: 'native-extended' }
    const { onChange } = mountStateful([{ id: 'pi', reasoningEfforts: initial }])
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(reasoningTrigger(card))
    for (const level of [en.reasoningNone, 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      expect(screen.getByRole('menuitemcheckbox', { name: level })).toBeTruthy()
    }
    expect(screen.getByRole('menuitemcheckbox', { name: 'medium' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'medium' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'low' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ id: 'pi', reasoningEfforts: {
      off: 'native-none', minimal: 'native-brief', xhigh: 'native-extended',
      low: 'low',
    } }])
  })

  it.each(['llm-pi-ai', 'llm-deepseek'])(
    'returns focus to the reasoning toggle when the last active level is removed for %s', (settingsNs) => {
      const efforts = settingsNs === 'llm-deepseek' ? ['off', 'low'] : { off: null, low: 'low' }
      mountStateful([{ id: 'single-level', reasoningEfforts: efforts }], settingsNs)
      fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
      const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
      const reasoning = within(card).getByRole('button', { name: en.reasoningSupport })
      fireEvent.click(reasoningTrigger(card))
      const low = screen.getByRole('menuitemcheckbox', { name: 'low' })
      low.focus()
      fireEvent.click(low)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(reasoning.getAttribute('aria-pressed')).toBe('false')
      expect(document.activeElement).toBe(reasoning)
    },
  )

  it('keeps DeepSeek off-only while disabled and restores selected non-off levels when reenabled', () => {
    const { onChange } = mountStateful([{ id: 'deepseek', reasoningEfforts: ['off'] }], 'llm-deepseek')
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const reasoning = within(card).getByRole('button', { name: en.reasoningSupport })
    expect(reasoning.getAttribute('aria-pressed')).toBe('false')
    expect(within(card).queryByRole('button', { name: name => name.startsWith(`${en.reasoningLevels}: `) })).toBeNull()
    fireEvent.click(reasoning)
    expect(reasoningTrigger(card)).toBeTruthy()
    fireEvent.click(reasoningTrigger(card))
    for (const level of ['minimal', 'medium', 'xhigh']) {
      expect(screen.queryByRole('menuitemcheckbox', { name: level })).toBeNull()
    }
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'low' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^high$/ }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ id: 'deepseek', reasoningEfforts: ['off', 'max'] }])
  })

  it('keeps one model modal open and discards drafts on Escape, backdrop, or Close', () => {
    const { onChange } = mountStateful([{ id: 'first' }, { id: 'second' }])
    const first = screen.getByRole('button', { name: `${en.modelAdvanced} 1` })
    const second = screen.getByRole('button', { name: `${en.modelAdvanced} 2` })
    fireEvent.click(first)
    const firstCard = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(firstCard.contains(document.activeElement)).toBe(true)
    fireEvent.click(within(firstCard).getByRole('button', { name: en.visionSupport }))
    fireEvent.click(second)
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('dialog', { name: `${en.modelAdvanced} 2` })).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: `${en.modelAdvanced} 1` })).toBeNull()
    const secondCard = screen.getByRole('dialog', { name: `${en.modelAdvanced} 2` })
    expect(within(secondCard).getByRole('textbox', { name: `${en.modelContextWindow} 2` })).toBeTruthy()
    expect(within(secondCard).getByRole('button', { name: en.reasoningSupport })).toBeTruthy()
    fireEvent.click(within(secondCard).getByRole('button', { name: en.reasoningSupport }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: `${en.modelAdvanced} 2` })).toBeNull()
    expect(document.activeElement).toBe(second)
    fireEvent.click(first)
    expect(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` }))
      .getByRole('button', { name: en.visionSupport }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` }))
      .getByRole('button', { name: en.visionSupport }))
    const backdrop = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
      .parentElement?.querySelector<HTMLElement>('[aria-hidden="true"]')
    expect(backdrop).toBeTruthy()
    fireEvent.click(backdrop as HTMLElement)
    expect(screen.queryByRole('dialog', { name: `${en.modelAdvanced} 1` })).toBeNull()
    expect(first.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(first)
    fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` }))
      .getByRole('button', { name: en.close }))
    expect(document.activeElement).toBe(first)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('dismisses the levels menu first on Escape while keeping the unsaved model editor open', () => {
    const { onChange } = mountStateful([{ id: 'first', reasoningEfforts: { off: null, low: 'low' } }])
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const levels = reasoningTrigger(card)
    fireEvent.click(levels)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'high' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(card.isConnected).toBe(true)
    expect(levels.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(levels)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(card.isConnected).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('discards unsaved capability and capacity changes on Cancel', () => {
    const { onChange } = mountStateful([{ id: 'first', input: ['text'], maxTokens: 8_000 }])
    const trigger = screen.getByRole('button', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(trigger)
    let card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(within(card).getByRole('button', { name: en.visionSupport }))
    fireEvent.change(within(card).getByRole('textbox', { name: `${en.modelMaxTokens} 1` }),
      { target: { value: '16K' } })
    fireEvent.click(within(card).getByRole('button', { name: en.cancel }))
    expect(card.isConnected).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(within(card).getByRole('button', { name: en.visionSupport }).getAttribute('aria-pressed')).toBe('false')
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `${en.modelMaxTokens} 1` }).value).toBe('8K')
  })

  it('commits valid capacities and vision only on Save, then round-trips their display', () => {
    const { onChange } = mountStateful([{ id: 'first', input: ['text'], contextWindow: 2_000 }])
    const trigger = screen.getByRole('button', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const vision = within(card).getByRole('button', { name: en.visionSupport })
    expect(vision.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(vision)
    fireEvent.change(within(card).getByRole('textbox', { name: `${en.modelContextWindow} 1` }),
      { target: { value: '256K' } })
    fireEvent.change(within(card).getByRole('textbox', { name: `${en.modelMaxTokens} 1` }),
      { target: { value: '1M' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      { id: 'first', input: ['text', 'image'], contextWindow: 256_000, maxTokens: 1_000_000 },
    ])
    fireEvent.click(trigger)
    const saved = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(within(saved).getByRole<HTMLInputElement>('textbox', { name: `${en.modelContextWindow} 1` }).value).toBe('256K')
    expect(within(saved).getByRole<HTMLInputElement>('textbox', { name: `${en.modelMaxTokens} 1` }).value).toBe('1M')
  })

  it('hints the capacity fallback its channel actually applies', () => {
    const face = {
      modelSchema: piModel,
      capacityHints: { contextWindow: '256K', maxTokens: '32K' },
      models: [{ id: 'probe' }],
      onChange: vi.fn(),
      probe: { settingsNs: 'llm-pi-ai' },
      api: { llm: {} } as never,
      t: (key: keyof typeof en) => en[key],
      disabled: false,
    }
    render(<ModelListEditor {...face} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    let card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    // pi-ai 路由的空字段提示是模型编辑器自带的近似回退值。
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `${en.modelContextWindow} 1` }).placeholder)
      .toBe('256K')
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `${en.modelMaxTokens} 1` }).placeholder)
      .toBe('32K')
    cleanup()
    // DeepSeek 渠道按它自己的回退提示，否则留空时推理容量与提示相左。
    render(<ModelListEditor {...face} modelSchema={deepseekModel}
      capacityHints={{ contextWindow: '256K', maxTokens: '256K' }} probe={{ settingsNs: 'llm-deepseek' }} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `${en.modelContextWindow} 1` }).placeholder)
      .toBe('256K')
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `${en.modelMaxTokens} 1` }).placeholder)
      .toBe('256K')
  })

  it.each([
    [en.modelContextWindow, 'garbage'], [en.modelContextWindow, '0'], [en.modelContextWindow, '-1'],
    [en.modelContextWindow, '1.5'], [en.modelContextWindow, '1.0001K'], [en.modelMaxTokens, 'garbage'],
  ])('does not save invalid %s capacity %s', (label, value) => {
    const { onChange } = mountStateful([{ id: 'first', contextWindow: 2_000 }])
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const field = within(card).getByRole<HTMLInputElement>('textbox', { name: `${label} 1` })
    fireEvent.change(field, { target: { value } })
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(card.isConnected).toBe(true)
    expect(field.value).toBe(value)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('groups by version family without inferring capabilities from IDs', () => {
    expect(modelFamily('agnes-2.5-flash')).toBe('agnes-2.5')
    expect(modelFamily('ag-1.0')).toBe('ag-1.0')
  })

  it('searches discovered IDs, imports a family, and declares explicit default capabilities', async () => {
    const { onChange } = mount()
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    const dialog = await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })
    fireEvent.change(screen.getByRole('textbox', { name: en.searchModels }), { target: { value: 'agnes' } })
    expect(dialog.textContent).not.toContain('ag-1.0')
    fireEvent.click(screen.getByRole('button', { name: `${en.addFamily} agnes-2.5` }))
    expect(onChange).toHaveBeenCalledWith([
      { id: 'agnes-2.5-flash', name: 'Agnes 2.5 Flash', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
      { id: 'agnes-2.5-pro', name: 'Agnes 2.5 Pro', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
    ])
    expect(dialog.querySelectorAll('[role="tab"]')).toHaveLength(0)
  })

  it('uses DeepSeek model capability fields and does not fetch until requested', async () => {
    const { onChange, discoverModels } = mount('llm-deepseek')
    expect(discoverModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.addModel }))
    expect(onChange).toHaveBeenCalledWith([{ id: '', inputModalities: ['text', 'image'], reasoningEfforts: ['off', 'low', 'high', 'max'] }])
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    await waitFor(() => { expect(discoverModels).toHaveBeenCalledTimes(1) })
  })

  it('limits new DeepSeek models to off when channel thinking is disabled', async () => {
    const { onChange } = mount('llm-deepseek', true)
    fireEvent.click(screen.getByRole('button', { name: en.addModel }))
    expect(onChange).toHaveBeenCalledWith([{ id: '', inputModalities: ['text', 'image'], reasoningEfforts: ['off'] }])
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })
    fireEvent.click(screen.getByRole('button', { name: `${en.addModel} ag-1.0` }))
    expect(onChange).toHaveBeenCalledWith([{ id: 'ag-1.0', name: 'Ag 1.0', inputModalities: ['text', 'image'], reasoningEfforts: ['off'] }])
  })

  it('starts unselected and imports only candidates visible when Select all is clicked', async () => {
    const { onChange } = mountStateful()
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    const dialog = await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').map(box => box.checked)).toEqual([false, false, false, false, false])
    const candidate = within(dialog).getByRole('checkbox', { name: 'agnes-2.5-flash' })
    expect(candidate.closest('label')?.querySelector('[aria-hidden="true"] svg')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.fetchAdopt }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.fetchSelectAll }))
    fireEvent.change(screen.getByRole('textbox', { name: en.searchModels }), { target: { value: 'flash' } })
    expect(screen.getByRole('button', { name: en.fetchAdopt }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.fetchSelectAll }))
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'agnes-2.5-flash' }).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.fetchAdopt }))
    expect(dialog.isConnected).toBe(false)
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'agnes-2.5-flash', name: 'Agnes 2.5 Flash', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
    ])
  })

  it('marks a directly imported item and family as added, without re-importing them through Add selected', async () => {
    const { onChange } = mountStateful()
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })
    fireEvent.click(screen.getByRole('checkbox', { name: 'agnes-2.5-flash' }))
    fireEvent.click(screen.getByRole('button', { name: `${en.addModel} agnes-2.5-flash` }))
    expect(screen.getByRole('button', { name: `${en.addedModel} agnes-2.5-flash` }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: en.fetchAdopt }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: `${en.addFamily} agnes-2.5` }))
    expect(screen.getByRole('button', { name: `${en.familyAdded} agnes-2.5` }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: `${en.addedModel} agnes-2.5-pro` }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'ag-1.0' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'kimi-k3' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'kimi-k3-pro' }))
    fireEvent.click(screen.getByRole('button', { name: en.fetchAdopt }))
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'agnes-2.5-flash', name: 'Agnes 2.5 Flash', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
      { id: 'agnes-2.5-pro', name: 'Agnes 2.5 Pro', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
      { id: 'ag-1.0', name: 'Ag 1.0', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
      { id: 'kimi-k3', name: '服务端指定名称', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
      { id: 'kimi-k3-pro', name: 'Kimi K3 Pro', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
    ])
  })

  it.each(['item', 'family', 'selected'] as const)(
    'preserves two unfinished model drafts when importing a discovered %s', async (mode) => {
      const { onChange } = mountStateful()
      fireEvent.click(screen.getByRole('button', { name: en.addModel }))
      fireEvent.click(screen.getByRole('button', { name: en.addModel }))
      fireEvent.change(screen.getByRole('textbox', { name: `${en.modelName} 1` }), { target: { value: 'first draft' } })
      fireEvent.change(screen.getByRole('textbox', { name: `${en.modelName} 2` }), { target: { value: 'second draft' } })
      fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
      await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })

      if (mode === 'item') {
        fireEvent.click(screen.getByRole('button', { name: `${en.addModel} ag-1.0` }))
      } else if (mode === 'family') {
        fireEvent.click(screen.getByRole('button', { name: `${en.addFamily} agnes-2.5` }))
      } else {
        fireEvent.click(screen.getByRole('checkbox', { name: 'ag-1.0' }))
        fireEvent.click(screen.getByRole('button', { name: en.fetchAdopt }))
      }

      const added = mode === 'family' ? ['agnes-2.5-flash', 'agnes-2.5-pro'] : ['ag-1.0']
      expect(onChange).toHaveBeenLastCalledWith([
        { id: '', name: 'first draft', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
        { id: '', name: 'second draft', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
        ...added.map(id => ({ id, name: autoModelName(id), input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } })),
      ])
    },
  )

  it('does not replace an existing model when a discovered family includes the same ID', async () => {
    const { onChange } = mountStateful([{ id: 'agnes-2.5-flash', contextWindow: 111 }])
    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    await screen.findByRole('dialog', { name: `HaiChat ${en.models}` })
    expect(screen.getByRole('button', { name: `${en.addedModel} agnes-2.5-flash` }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: `${en.addFamily} agnes-2.5` }))
    expect(onChange).toHaveBeenLastCalledWith([
      { id: 'agnes-2.5-flash', contextWindow: 111 },
      { id: 'agnes-2.5-pro', name: 'Agnes 2.5 Pro', input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
    ])
  })

  it('focuses search on opening and returns focus to fetch when closing', async () => {
    mount()
    const fetch = screen.getByRole('button', { name: en.fetchModels })
    fireEvent.click(fetch)
    const search = await screen.findByRole('textbox', { name: en.searchModels })
    expect(document.activeElement).toBe(search)
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(document.activeElement).toBe(fetch)
  })

  it('keeps row ID/name edits while the floating editor saves its own draft without a reset control', () => {
    const onChange = vi.fn()
    function Fixture() {
      const [models, setModels] = useState<ModelDraft[]>([{ id: 'same', contextWindow: 2_000 }])
      return <ModelListEditor models={models} overridden={true} onChange={(next) => { onChange(next); setModels(next) }}
        modelSchema={piModel} probe={{ settingsNs: 'llm-pi-ai', provider: 'test' }} api={{ llm: {} } as never}
        t={key => en[key]} disabled={false} />
    }
    render(<Fixture />)
    expect(screen.queryByRole('button', { name: en.resetModels })).toBeNull()
    expect(screen.queryByText(en.modelsCustomized)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'edited' } })
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelName} 1` }), { target: { value: 'Visible' } })
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    fireEvent.change(within(card).getByRole('textbox', { name: `${en.modelContextWindow} 1` }),
      { target: { value: '4K' } })
    expect(onChange).toHaveBeenCalledTimes(2)
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenLastCalledWith([{ id: 'edited', name: 'Visible', contextWindow: 4_000 }])
  })

  it('does not emit a change when an inherited model editor is saved untouched', () => {
    const onChange = vi.fn()
    render(<ModelListEditor models={[{ id: 'inherited' }]} overridden={false} onChange={onChange}
      modelSchema={deepseekModel} probe={{ settingsNs: 'llm-deepseek', provider: 'deepseek-official' }} api={{ llm: {} } as never}
      inheritedReasoningEfforts={['off', 'low', 'high', 'max']}
      t={key => en[key]} disabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).not.toHaveBeenCalled()
    expect(card.isConnected).toBe(false)
  })

  it('rejects DeepSeek false and empty levels before a settings write', () => {
    expect(validateModels([{ id: 'x', reasoningEfforts: false }], { reasoning: 'array' })?.key).toBe('modelReasoningInvalid')
    expect(validateModels([{ id: 'x', reasoningEfforts: [] }], { reasoning: 'array' })?.key).toBe('modelReasoningInvalid')
    expect(validateModels([{ id: 'x', reasoningEfforts: ['off'] }], { reasoning: 'array' })).toBeUndefined()
    expect(validateModels([{ id: 'x', reasoningEfforts: false }], { reasoning: 'map' })).toBeUndefined()
  })

  it('converts the DeepSeek reasoning switch to off-only without losing inherited default support', () => {
    const onChange = vi.fn()
    render(<ModelListEditor models={[{ id: 'inherited' }]} onChange={onChange}
      inheritedReasoningEfforts={['off', 'low', 'high', 'max']}
      modelSchema={deepseekModel} probe={{ settingsNs: 'llm-deepseek', provider: 'deepseek-official' }} api={{ llm: {} } as never}
      t={key => en[key]} disabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    const card = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const reasoning = within(card).getByRole('button', { name: en.reasoningSupport })
    expect(reasoning.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(reasoning)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: en.save }))
    expect(onChange).toHaveBeenCalledWith([{ id: 'inherited', reasoningEfforts: ['off'] }])
  })
})
