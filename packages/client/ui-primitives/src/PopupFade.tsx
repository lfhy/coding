/** 让受控浮层在关闭时立即退出交互，原位置的内容只保留到透明度过渡结束。 */
import { cloneElement, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentPropsWithRef, ReactElement, RefObject } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import css from './PopupFade.module.css'

type Panel = ReactElement<ComponentPropsWithRef<'div'>, 'div'>

/**
 * 在原有定位节点上淡入淡出，不引入额外布局。关闭时保留最后一帧的内容和定位，
 * 不等待子元素的动画。快速重新打开会沿用同一节点并取消上一次卸载。
 * @param props.children - 打开时传入一个 div，关闭时传入 false 或 null。
 * @param props.panelRef - 浮层定位或聚焦使用的引用，由此组件绑定到 div。
 * @param props.portal - 传入挂载容器或 body 时将浮层渲染到指定位置。
 * @returns 当前浮层或淡出完成后的空节点。
 */
export function PopupFade({ children, panelRef, portal }: {
  children: Panel | false | null
  panelRef?: RefObject<HTMLDivElement>
  portal?: Element | 'body' | undefined
}) {
  const localRef = useRef<HTMLDivElement>(null)
  const ref = panelRef ?? localRef
  const [last, setLast] = useState<Panel | null>(null)
  useLayoutEffect(() => {
    if (children) {
      setLast(children)
      return
    }
    // 仅等待浏览器实际创建的过渡。减少动态效果、首帧即关闭或无动画 API 时同步卸载。
    const animations = typeof ref.current?.getAnimations === 'function' ? ref.current.getAnimations() : []
    const fade = animations.find(animation =>
      'transitionProperty' in animation && animation.transitionProperty === 'opacity')
    if (!fade) {
      setLast(null)
      return
    }
    let current = true
    const finish = () => { if (current) setLast(null) }
    void fade.finished.then(finish, finish)
    return () => { current = false }
  }, [children, ref])

  const panel = children || last
  if (!panel) return null
  const visible = cloneElement(panel, {
    ref,
    className: clsx(panel.props.className, css.panel),
    ...children ? {} : { inert: '', 'aria-hidden': true, role: undefined, id: undefined },
  })
  return portal === undefined ? visible : createPortal(visible, portal === 'body' ? document.body : portal)
}
