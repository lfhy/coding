// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Toast } from '../src/Toast.tsx'
import type { DesktopOverlayRequest } from '../src/desktop-overlay.ts'

afterEach(cleanup)

describe('Toast', () => {
  it('announces its text and reports done after the hold-and-fade lifetime', () => {
    vi.useFakeTimers()
    try {
      const onDone = vi.fn()
      const view = render(<Toast text="最多添加 50 张图片" icon={<svg data-testid="icon" />} onDone={onDone} />)
      const banner = view.getByRole('alert')
      expect(banner.textContent).toContain('最多添加 50 张图片')
      expect(view.getByTestId('icon')).toBeTruthy()
      vi.advanceTimersByTime(3999)
      expect(onDone).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(onDone).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('centers over its anchor and re-measures on window resize', () => {
    vi.useFakeTimers()
    try {
      const anchor = document.createElement('div')
      document.body.appendChild(anchor)
      anchor.getBoundingClientRect = () => ({ left: 100, width: 400 }) as DOMRect
      const view = render(<Toast text="anchored" anchor={anchor} onDone={vi.fn()} />)
      expect(view.getByRole('alert').style.left).toBe('300px')
      anchor.getBoundingClientRect = () => ({ left: 200, width: 400 }) as DOMRect
      fireEvent(window, new Event('resize'))
      expect(view.getByRole('alert').style.left).toBe('400px')
      anchor.remove()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders without an icon and cancels its timer on unmount', () => {
    vi.useFakeTimers()
    try {
      const onDone = vi.fn()
      const view = render(<Toast text="plain" onDone={onDone} />)
      expect(view.getByRole('alert').querySelector('[aria-hidden]')).toBeNull()
      view.unmount()
      vi.advanceTimersByTime(10_000)
      expect(onDone).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('桌面原生页面存在时交给不抢焦点的透明通知层', async () => {
    const show = vi.fn<(request: DesktopOverlayRequest) => Promise<boolean>>(async () => true)
    const hide = vi.fn(async () => undefined)
    const overlay = { show, hide, subscribe: () => () => {} }
    const view = render(<Toast text="无法调整页面尺寸，请稍后重试" overlay={overlay} onDone={vi.fn()} />)
    await waitFor(() => { expect(show).toHaveBeenCalledOnce() })
    const call = show.mock.calls[0]
    if (call === undefined) throw new Error('native toast was not shown')
    const request = call[0]
    expect(request.focus).toBe(false)
    expect(request.dismissOnBlur).toBe(false)
    expect(request.content.html).toContain('无法调整页面尺寸，请稍后重试')
    expect(view.queryByRole('alert')).toBeNull()
    view.unmount()
    expect(hide).toHaveBeenCalledWith(expect.stringMatching(/^desktop-toast-/u))
  })
})
