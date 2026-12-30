// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { ResponsiveViewport } from '../src/client/ResponsiveViewport.tsx'
import { resizeViewport, viewportDimension, viewportLayout, type BrowserViewportChoice } from '../src/client/viewport-layout.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const desktop = { width: 1280, height: 800 }
const phone = { width: 390, height: 844 }
const labels: Record<string, string> = en
const label = (key: string) => labels[key] ?? key

function mount(apply: (size: BrowserViewportChoice) => Promise<void> = async () => {}) {
  const submit = vi.fn(apply)
  const exit = vi.fn()
  function Test() {
    const [size, setSize] = useState(desktop)
    return <ResponsiveViewport size={size} t={label} busy={false} shown onExit={exit}
      onSize={async (next) => { await submit(next); setSize(next) }}>
      <div data-testid="page" />
    </ResponsiveViewport>
  }
  return { ...render(<Test />), submit, exit }
}

describe('响应式画面几何', () => {
  it('适应面板时为手柄留空间，比例不超过原始尺寸，固定缩放只裁剪可见区域', () => {
    const available = { width: 676, height: 618 }
    expect(viewportLayout(available, desktop, null)).toEqual({
      width: 640, height: 400, visibleWidth: 640, visibleHeight: 400, scale: 0.5,
    })
    expect(viewportLayout(available, desktop, 1)).toEqual({
      width: 1280, height: 800, visibleWidth: 640, visibleHeight: 600, scale: 1,
    })
    expect(viewportLayout(desktop, { width: 400, height: 300 }, null).scale).toBe(1)
    expect(viewportLayout(available, phone, null).height).toBe(600)
    expect(viewportLayout(available, phone, 1, 11)).toMatchObject({ width: 390, visibleWidth: 401 })
    expect(viewportLayout(available, { width: 844, height: 390 }, 1, 11))
      .toMatchObject({ height: 390, visibleHeight: 401 })
  })

  it('左右手柄绕中心对称移动，底边不改宽度，底角同时改宽高并限制边界', () => {
    expect(resizeViewport(phone, 'left', 10, 66, 0.5)).toEqual({ width: 350, height: 844 })
    expect(resizeViewport(phone, 'right', 10, 66, 0.5)).toEqual({ width: 430, height: 844 })
    expect(resizeViewport(phone, 'bottom', 10, 66, 0.5)).toEqual({ width: 390, height: 976 })
    expect(resizeViewport(phone, 'bottom-right', 10, 66, 0.5)).toEqual({ width: 430, height: 976 })
    expect(resizeViewport(phone, 'bottom-left', -5000, -900, 1)).toEqual({ width: 3840, height: 200 })
    expect(resizeViewport(phone, 'bottom-right', -5000, 3000, 1)).toEqual({ width: 200, height: 2160 })
  })

  it('拒绝不完整的数字、错误格式和超界输入', () => {
    for (const value of ['', ' 390', '1e3', '834.5', '100px', '199', '3841']) {
      expect(viewportDimension(value, 'width')).toBeNull()
    }
    expect(viewportDimension('200', 'width')).toBe(200)
    expect(viewportDimension('3840', 'width')).toBe(3840)
    expect(viewportDimension('2161', 'height')).toBeNull()
    expect(viewportDimension('2160', 'height')).toBe(2160)
  })
})

describe('响应式尺寸工具栏', () => {
  it('连续编辑宽高只提交一次，错误可撤销，改变缩放不提交尺寸，不重挂页面', async () => {
    const view = mount()
    const page = screen.getByTestId('page')
    const width = screen.getByLabelText(en.viewportCustomWidth) as HTMLInputElement
    const height = screen.getByLabelText(en.viewportCustomHeight) as HTMLInputElement
    fireEvent.change(width, { target: { value: '100' } })
    fireEvent.keyDown(width, { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toBe(en.viewportInvalid)
    expect(view.submit).not.toHaveBeenCalled()
    fireEvent.keyDown(width, { key: 'Escape' })
    expect(width.value).toBe('1280')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(width, { target: { value: '390' } })
    fireEvent.blur(width, { relatedTarget: height })
    expect(view.submit).not.toHaveBeenCalled()
    fireEvent.change(height, { target: { value: '844' } })
    await act(async () => { fireEvent.keyDown(height, { key: 'Enter' }) })
    expect(view.submit).toHaveBeenCalledExactlyOnceWith(phone)
    fireEvent.change(screen.getByLabelText(en.viewportZoom), { target: { value: '0.5' } })
    expect(view.submit).toHaveBeenCalledOnce()
    await act(async () => { fireEvent.click(screen.getByLabelText(en.viewportRotate)) })
    expect(view.submit).toHaveBeenLastCalledWith({ width: 844, height: 390 })
    expect(screen.getByTestId('page')).toBe(page)
    fireEvent.click(screen.getByLabelText(en.viewportExit))
    expect(view.exit).toHaveBeenCalledOnce()
  })

  it('失焦提交，无法交换超长边时保持实测尺寸，预设和键盘操作共用同一目标', async () => {
    const view = mount()
    const width = screen.getByLabelText(en.viewportCustomWidth)
    fireEvent.change(width, { target: { value: '3840' } })
    await act(async () => { fireEvent.blur(width) })
    expect(view.submit).toHaveBeenCalledExactlyOnceWith({ width: 3840, height: 800 })
    expect(screen.getByLabelText(en.viewportRotate)).toHaveProperty('disabled', true)
    await act(async () => { fireEvent.change(screen.getByLabelText(en.viewportPreset), { target: { value: 'mobile' } }) })
    expect(view.submit).toHaveBeenLastCalledWith(phone)
    const left = screen.getByRole('separator', { name: en.viewportResizeLeft })
    await act(async () => { fireEvent.keyDown(left, { key: 'ArrowLeft', shiftKey: true }) })
    expect(view.submit).toHaveBeenLastCalledWith({ width: 400, height: 844 })
    const bottom = screen.getByRole('separator', { name: en.viewportResizeBottom })
    await act(async () => { fireEvent.keyDown(bottom, { key: 'ArrowUp' }) })
    expect(view.submit).toHaveBeenLastCalledWith({ width: 400, height: 843 })
  })

  it('上一条请求没有完成时，合并多次拖动，只跟进最终落点', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<undefined>()
    const view = mount(() => gate.promise)
    const right = screen.getByRole('separator', { name: en.viewportResizeRight })
    Object.defineProperty(right, 'setPointerCapture', { value: vi.fn() })
    const drag = (clientX: number) => ({ clientX, clientY: 100, button: 0, pointerId: 3 })
    fireEvent.pointerDown(right, drag(500))
    fireEvent.pointerMove(right, drag(480))
    act(() => { vi.advanceTimersByTime(120) })
    expect(view.submit).toHaveBeenCalledExactlyOnceWith({ width: 1240, height: 800 })
    fireEvent.pointerMove(right, drag(460))
    fireEvent.pointerMove(right, drag(440))
    fireEvent.pointerUp(right, drag(440))
    expect(view.submit).toHaveBeenCalledOnce()
    await act(async () => { gate.resolve(undefined) })
    expect(view.submit).toHaveBeenCalledTimes(2)
    expect(view.submit).toHaveBeenLastCalledWith({ width: 1160, height: 800 })
    expect(right.getAttribute('aria-valuenow')).toBe('1160')
  })
})
