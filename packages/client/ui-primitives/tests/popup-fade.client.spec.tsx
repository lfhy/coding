// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Menu, PopupFade } from 'coding-client-ui-primitives'

afterEach(cleanup)

/** jsdom 不产生 CSS 过渡。只替代浏览器报告的动画及其完成信号。 */
function pendingFade(panel: HTMLElement) {
  const finish = Promise.withResolvers<undefined>()
  Object.defineProperty(panel, 'getAnimations', {
    configurable: true,
    value: () => [
      { finished: Promise.resolve() },
      { transitionProperty: 'opacity', finished: finish.promise },
    ],
  })
  return finish
}

describe('浮层开合', () => {
  it('关闭立即撤出交互，保留最后的内容和位置到淡出结束', async () => {
    const ref = createRef<HTMLDivElement>()
    const view = render(<PopupFade panelRef={ref} portal="body">
      <div role="dialog" id="model" style={{ right: 24 }}>当前模型</div>
    </PopupFade>)
    const panel = screen.getByRole('dialog')
    expect(ref.current).toBe(panel)
    expect(panel.parentElement).toBe(document.body)
    const fade = pendingFade(panel)
    view.rerender(<PopupFade panelRef={ref} portal="body">{null}</PopupFade>)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.getElementById('model')).toBeNull()
    expect(panel.hasAttribute('inert')).toBe(true)
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(panel.style.right).toBe('24px')
    expect(panel.textContent).toBe('当前模型')
    expect(panel.isConnected).toBe(true)
    await act(async () => { fade.resolve(undefined) })
    expect(ref.current).toBeNull()
    expect(panel.isConnected).toBe(false)
  })

  it('快速重新打开共享菜单时复用节点，旧过渡取消后不会卸载新内容', async () => {
    const menu = (open: boolean, label: string) => <Menu open={open} anchor={<button>切换</button>}
      items={[{ id: 'option', label }]} onSelect={() => {}} onClose={() => {}} />
    const view = render(menu(true, '旧选项'))
    const panel = screen.getByRole('menu')
    const first = pendingFade(panel)
    view.rerender(menu(false, ''))
    expect(panel.textContent).toContain('旧选项')
    view.rerender(menu(true, '新选项'))
    await act(async () => { first.reject(new Error('过渡反向')) })
    expect(screen.getByRole('menu')).toBe(panel)
    expect(panel.hasAttribute('inert')).toBe(false)
    expect(screen.getByRole('menuitem', { name: '新选项' })).toBeTruthy()
    const second = pendingFade(panel)
    view.rerender(menu(false, ''))
    await act(async () => { second.reject(new Error('开启减少动态效果')) })
    expect(panel.isConnected).toBe(false)
  })

  it('没有透明度过渡时立即卸载，不等待其他动画', () => {
    const view = render(<PopupFade><div role="dialog">选项</div></PopupFade>)
    const panel = screen.getByRole('dialog')
    Object.defineProperty(panel, 'getAnimations', { value: () => [{ transitionProperty: 'color' }] })
    view.rerender(<PopupFade>{null}</PopupFade>)
    expect(panel.isConnected).toBe(false)
  })
})
