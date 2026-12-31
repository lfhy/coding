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
        offTitle: '选中滑轨最右端的 ∞ 或按 End 开启持续模式',
        waitingTitle: '持续模式已开启，等待创建目标。目标创建后将自动继续工作。',
        pausedTitle: '持续模式已开启，目标已暂停。可在目标栏恢复，或切换推理档位退出持续模式。',
        onTitle: '持续模式已开启（深度工作）。向左拖动或点击其他档位即可退出',
        auditTitle: '持续模式正在独立复查与打磨。向左拖动或点击其他档位即可退出',
        ariaOn: '关闭持续模式',
        ariaOff: '开启持续模式',
      },
      en: {
        offTitle: 'Select ∞ at the right end of the slider or press End to enable persistent mode.',
        waitingTitle: 'Persistent mode is waiting for a goal. Work continues automatically once a goal is created.',
        pausedTitle: 'Persistent mode is on. Resume the paused goal from the goal bar or choose another level to exit.',
        onTitle: 'Persistent mode is on. Drag left or choose another level to exit.',
        auditTitle: 'Independent review in progress. Drag left or choose another level to exit.',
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
    function ContinuousModelLabel({ model, sessionId, useSession, onModeChange, refreshModel }) {
      const running = useSession(session => session.running)
      const refresh = React.useRef()
      // 主会话在独立复核期间会转为空闲。轮次交接即校准，仍由同一条轮询负责后续同步。
      useLayoutEffect(() => { refresh.current?.() }, [running])
      useLayoutEffect(() => {
        if (!sessionId) return
        let active = true
        let timer
        let pollRequest
        let pending = false
        let status = { enabled: false, fastMode: false, phase: null }
        let presented
        let startedAt = null

        const publish = (state, error = '') => {
          const copy = language()
          const { enabled, fastMode } = state
          const title = error || (!enabled ? copy.offTitle : state.paused ? copy.pausedTitle : state.phase === 'audit' ? copy.auditTitle
            : state.waiting ? copy.waitingTitle : copy.onTitle)
          const clock = status.enabled && !status.paused ? {
            startedAt, background: status.phase === 'audit' || status.goal?.phase === 'active',
          } : undefined
          if (presented && presented.enabled === enabled && presented.fastMode === fastMode
            && presented.timer?.startedAt === clock?.startedAt && presented.timer?.background === clock?.background
            && presented.pending === pending && presented.title === title) return
          presented = {
            label: 'Persistent', enabled, fastMode, timer: clock, title, pending, issue: Boolean(error),
            toggle: enabled => change('toggle', enabled),
            setFastMode: enabled => change('fast-mode', enabled),
          }
          onModeChange(presented)
        }

        const readStatus = async (response) => {
          const payload = await response.json()
          if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || `HTTP ${response.status}`)
          const next = payload.state
          if (next?.sessionId !== sessionId || typeof next.enabled !== 'boolean' || typeof next.fastMode !== 'boolean'
            || !Number.isFinite(next.elapsedMs) || next.elapsedMs < 0 || typeof next.paused !== 'boolean') {
            throw new Error('Invalid persistent mode status')
          }
          return next
        }

        const accept = (next) => {
          const restored = status.enabled && !next.enabled
          // 用服务端累计时长换算本机时间，避免两端时钟差。亚秒级的网络波动不重置秒表。
          const estimate = next.enabled && next.elapsedMs > 0 ? Date.now() - next.elapsedMs : null
          if (startedAt === null || estimate === null || Math.abs(estimate - startedAt) >= 1000) startedAt = estimate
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
          clearTimeout(timer)
          if (pending || document.hidden) {
            timer = setTimeout(poll, document.hidden ? HIDDEN_POLL_INTERVAL_MS : POLL_INTERVAL_MS)
            return
          }
          pollRequest?.abort()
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
            if (active && pollRequest === controller) timer = setTimeout(poll, POLL_INTERVAL_MS)
          }
        }

        // 首次应答前没有可操作的开关状态，不能把本地占位值当成用户选择。
        refresh.current = () => { if (status.enabled && !pending) void poll() }
        void poll()
        return () => {
          active = false
          refresh.current = undefined
          clearTimeout(timer)
          pollRequest?.abort()
          onModeChange(null)
        }
      }, [sessionId, onModeChange, refreshModel])

      return model.name
    }

    function ContinuousChip({ sessionId, mode, locked, asStop }) {
      if (!sessionId || !mode) return null
      const { enabled } = mode
      const icon = h(Icon, { name: 'model-infinity', size: 18 })
      if (asStop) {
        return h('span', { 'data-continuous-stop': '', 'aria-hidden': true }, icon)
      }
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
          title: mode.issue ? mode.title : switchLabel,
          // 请求期间保留焦点，由点击处理器拦截重复操作。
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
        icon,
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
