// 持续模式 UI 通过模块加载器运行，组件边界由宿主 slot 契约负责。
/* oxlint-disable -- 该文件是内置浏览器模块的自包含渲染实现。 */
// @ts-nocheck
window.__ModuleLoader__.load({
  id: 'coding-continuous-mode',
  factory(require) {
    const React = require('react')
    const { Icon } = require('coding-client-ui-icons')
    const h = React.createElement
    const { useLayoutEffect } = React

    const POLL_INTERVAL_MS = 3000
    const HIDDEN_POLL_INTERVAL_MS = 5000

    const COPY = {
      zh: {
        onTitle: '持续模式已开启（深度工作）：自动续跑直到工作目标完成，然后继续进入独立复查与打磨阶段。再次点击 ∞ 可关闭并恢复原生推理档位',
        auditTitle: '持续模式已开启（独立复查与打磨）：正在继续查漏补缺并验证。再次点击 ∞ 可关闭并恢复原生推理档位',
        ariaOn: '关闭持续模式',
        ariaOff: '开启持续模式',
      },
      en: {
        onTitle: 'Persistent mode is on. Click ∞ again to switch off and restore your reasoning setting',
        auditTitle: 'Persistent mode is running its independent review. Click ∞ again to switch off and restore your reasoning setting',
        ariaOn: 'Turn off persistent mode',
        ariaOff: 'Turn on persistent mode',
      },
    }

    function language() {
      const lang = (typeof document !== 'undefined' && document.documentElement?.lang)
        || (typeof navigator !== 'undefined' && navigator.language)
        || 'zh'
      return /^zh/i.test(lang) ? COPY.zh : COPY.en
    }

    function requestUrl(sessionId) {
      return `/continuous-mode/api-v2/status?sessionId=${encodeURIComponent(sessionId)}`
    }

    // 模型标签常驻于会话，菜单关闭时也负责接收自动开启和复核完成后的状态变化。
    function ContinuousModelLabel({ model, sessionId, onModeChange, refreshModel }) {
      useLayoutEffect(() => {
        if (!sessionId) return
        let active = true
        let timer
        let pollRequest
        let pending = false
        let status = { enabled: false, fastMode: false, phase: null }
        let presented

        const publish = (state, error = '') => {
          const copy = language()
          const label = state.enabled ? 'Persistent' : null
          const fastMode = state.fastMode === true
          const title = error || (!state.enabled ? copy.ariaOff : state.phase === 'audit' ? copy.auditTitle : copy.onTitle)
          if (presented && presented.label === label && presented.fastMode === fastMode
            && presented.pending === pending && presented.title === title) return
          presented = {
            label, fastMode, title, pending, issue: Boolean(error),
            toggle: enabled => change('toggle', enabled),
            setFastMode: enabled => change('fast-mode', enabled),
          }
          onModeChange(presented)
        }

        const readStatus = async (response) => {
          const payload = await response.json()
          if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || `HTTP ${response.status}`)
          const next = payload.state
          if (next?.sessionId !== sessionId || typeof next.enabled !== 'boolean' || typeof next.fastMode !== 'boolean') {
            throw new Error('Invalid persistent mode status')
          }
          return next
        }

        const accept = (next) => {
          const restored = status.enabled && !next.enabled
          status = next
          publish(next)
          // 重新打开菜单时目录可能已读到临时提升的档位，退出后重新读取 Host 的恢复结果。
          if (restored) refreshModel()
        }

        async function change(action, enabled) {
          if (!active || pending) return false
          const fast = action === 'fast-mode'
          if (enabled === (fast ? status.fastMode : status.enabled)) return true
          pending = true
          pollRequest?.abort()
          publish(fast ? { ...status, fastMode: enabled } : enabled ? { ...status, enabled, phase: 'work' } : status)
          try {
            const response = await fetch(`/continuous-mode/api-v2/${action}`, {
              method: 'POST',
              cache: 'no-store',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                'x-continuous-mode': action,
              },
              body: JSON.stringify({ sessionId, enabled }),
            })
            const next = await readStatus(response)
            if (!active) return false
            pending = false
            accept(next)
            return true
          } catch (error) {
            pending = false
            if (active) publish(status, String(error?.message || error))
            return false
          }
        }

        const poll = async () => {
          if (!active) return
          if (pending || document.hidden) {
            timer = setTimeout(poll, document.hidden ? HIDDEN_POLL_INTERVAL_MS : POLL_INTERVAL_MS)
            return
          }
          const controller = new AbortController()
          pollRequest = controller
          try {
            const response = await fetch(requestUrl(sessionId), {
              method: 'GET',
              cache: 'no-store',
              credentials: 'same-origin',
              signal: controller.signal,
            })
            const next = await readStatus(response)
            if (active && !controller.signal.aborted) accept(next)
          } catch (error) {
            if (active && !controller.signal.aborted) publish(status, String(error?.message || error))
          } finally {
            if (active) timer = setTimeout(poll, POLL_INTERVAL_MS)
          }
        }

        publish(status)
        void poll()
        return () => {
          active = false
          clearTimeout(timer)
          pollRequest?.abort()
          onModeChange(null)
        }
      }, [sessionId, onModeChange, refreshModel])

      return model.name
    }

    function ContinuousChip({ sessionId, mode, locked }) {
      if (!sessionId || !mode) return null
      const enabled = mode.label !== null
      const switchLabel = enabled ? language().ariaOn : language().ariaOff
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'data-continuous-mode': enabled ? 'on' : 'off',
          'data-continuous-pending': mode.pending ? 'true' : undefined,
          'data-continuous-issue': mode.issue ? 'true' : undefined,
          'aria-checked': enabled ? 'true' : 'false',
          'aria-label': switchLabel,
          title: mode.title,
          // 请求期间保留焦点，避免原生 disabled 触发失焦并关闭弹层。
          'aria-disabled': mode.pending || locked,
          disabled: locked,
          onClick: (event) => {
            event.stopPropagation()
            if (!mode.pending) void mode.toggle(!enabled)
          },
          onMouseDown: (event) => {
            if (event.button !== 0) return
            event.preventDefault()
            event.currentTarget.focus({ preventScroll: true })
          },
        },
        h(Icon, { name: 'model-infinity', size: 18 }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'coding-continuous-mode',
          order: 12,
        }, ContinuousChip))
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
          id: 'coding-continuous-mode',
          order: 12,
        }, ContinuousModelLabel))
      },
    }
  },
})
