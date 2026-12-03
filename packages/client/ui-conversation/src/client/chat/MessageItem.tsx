// MessageItem：简单聊天节点——用户消息与已消费的插话气泡
// （右对齐，带时间与复制操作；分支只出现在助手回答下）、待处理消息（仅复制）、
// 上下文注入、压缩标记、重试展开和未知事件 JSON 行。

import { memo, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  ModelRetryNode, TurnErrorNode, UserMessageNode,
} from 'coding-client-runtime/client'
import { isImageEnvelope } from 'coding-client-runtime/client'
import { Button, ChatUserBubble, IconRefreshOutline16, JsonBlock, MessageText, StateDot } from 'coding-client-ui-primitives'
import type { ChatNodeOwnerProps, ChatNodeViewProps, ChatViewSlotProps } from '../contract/slots.ts'
import { stagedFileName } from '../contract/staged-file-mention.ts'
import { ReferenceIcon } from '../reference/ReferenceIcon.tsx'
import { CompactionItem } from './CompactionItem.tsx'
import { ContextInjectionRow } from './ContextInjectionRow.tsx'
import { MessageIconActions } from './MessageIconActions.tsx'
import css from './MessageItem.module.css'

type UserImage = Extract<UserMessageNode['content'][number], { type: 'image' }>

function contentParts(content: readonly unknown[]): {
  text: string
  images: { attachment: UserImage['attachment'] }[]
  rest: unknown[]
} {
  const texts: string[] = []
  const images: { attachment: UserImage['attachment'] }[] = []
  const rest: unknown[] = []
  for (const block of content) {
    const b = block as { type?: string; text?: string; attachment?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') {
      // 已发送图片的路径说明只服务模型，不进气泡文本，也不进复制内容。
      if (!isImageEnvelope(b.text)) texts.push(b.text)
    }
    else if (b.type === 'image' && b.attachment !== undefined) {
      images.push({ attachment: (b as UserImage).attachment })
    }
    else rest.push(block)
  }
  return { text: texts.join(''), images, rest }
}

function retrySeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

interface RetryCountdown {
  deadline: number
  seconds: number
}

function ModelRetryItem({ node, active, t }: {
  node: ModelRetryNode
  active: boolean
  t: ChatViewSlotProps['t']
}) {
  // Anchor the host-scheduled delay to this browser's first render of the
  // retry node. Host event time and Date.now() may belong to different clocks.
  const deadline = useMemo(() => Date.now() + node.delayMs, [node.delayMs, node.seq])
  const scheduledSeconds = retrySeconds(node.delayMs)
  const maximum = node.mode === 'normal' ? node.maxRetries : '∞'
  const [countdown, setCountdown] = useState<RetryCountdown>(() => ({
    deadline,
    seconds: retrySeconds(deadline - Date.now()),
  }))
  const remainingSeconds = countdown.deadline === deadline
    ? countdown.seconds
    : retrySeconds(deadline - Date.now())

  useEffect(() => {
    if (!active) return
    const updateCountdown = (): number => {
      const next = retrySeconds(deadline - Date.now())
      setCountdown(current => (
        current.deadline === deadline && current.seconds === next
          ? current
          : { deadline, seconds: next }
      ))
      return next
    }
    if (updateCountdown() === 1) return
    const timer = window.setInterval(() => {
      if (updateCountdown() === 1) window.clearInterval(timer)
    }, 250)
    return () => { window.clearInterval(timer) }
  }, [active, deadline])

  const label = active
    ? t('message.retry.active')
    : node.retryState === 'cancelled'
      ? t('message.retry.cancelled')
      : node.retryState === 'started'
        ? t('message.retry.started')
        : t('message.retry.scheduled')
  const seconds = active ? remainingSeconds : scheduledSeconds

  return (
    <details className={css.retryRow} data-active={active || undefined}>
      <summary className={css.retrySummary}>
        <span className={css.retryText} role="status">
          {t('message.retry.status', { label, retry: node.retry, maximum, seconds })}
        </span>
      </summary>
      <div className={css.retryDetails}>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.delay')}</span>
          {Math.round(node.delayMs)}ms
        </div>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.failure')}</span>
          {node.failure.message}
        </div>
      </div>
    </details>
  )
}

/** 终态失败行：失败原因、可选错误码，以及回到该轮用户消息的一次重发。 */
function TurnErrorItem({ node, onRetry, t }: {
  node: TurnErrorNode
  /** 重发该失败轮次开头的用户消息；拒绝表示这次重发没有被接纳。 */
  onRetry: () => Promise<void>
  t: ChatViewSlotProps['t']
}) {
  // 接纳前禁用按钮，避免同一行被连点成多次重发；接纳后立刻恢复可点。
  const [pending, setPending] = useState(false)
  const retry = (): void => {
    if (pending) return
    setPending(true)
    void onRetry()
      .catch(() => {
        // 拒绝原因由 promptError 在输入区呈现，这里只负责恢复按钮。
      })
      .finally(() => { setPending(false) })
  }
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="error" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.turnErrorTitle}>{t('message.turnError')}</span>
        <span className={css.turnErrorMessage}>{node.message}</span>
      </div>
      <div className={css.turnErrorActions}>
        {node.code !== undefined && <code className={css.turnErrorCode}>{node.code}</code>}
        <Button
          variant="ghost"
          size="sm"
          icon={<IconRefreshOutline16 />}
          title={t('message.turnError.retryHint')}
          disabled={pending}
          onClick={retry}
        >
          {t('retry')}
        </Button>
      </div>
    </div>
  )
}

/** Persistent, turn-positioned notice for a turn ended at the output-token cap. */
function TurnMaxTokensItem({ t }: {
  t: ChatViewSlotProps['t']
}) {
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="warning" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.maxTokensTitle}>{t('message.maxTokens')}</span>
        <span className={css.turnErrorMessage}>{t('message.maxTokens.hint')}</span>
      </div>
    </div>
  )
}

/**
 * Display projection of reference forms in a user bubble (free geometry — no
 * textarea alignment constraint here); everything else stays plain text. The
 * logged model text remains the single truth; this is presentation only.
 * Plain-text `/name` / `@name` word-boundary tokens decorate (the sent text
 * IS the reference — the bubble uses the same plainest token
 * scan as the composer, minus the lexicon: sent tokens were validated at
 * compose time, so shape alone decorates).
 */
function projectUserText(text: string, sessionLabels: readonly string[]): ReactNode {
  const ranges: { start: number; end: number; label: string; kind: 'session' | 'plain' }[] = []
  for (const rawLabel of [...new Set(sessionLabels)].sort((a, b) => b.length - a.length)) {
    const label = `@${rawLabel}`
    let start = text.indexOf(label)
    while (start >= 0) {
      ranges.push({ start, end: start + label.length, label, kind: 'session' })
      start = text.indexOf(label, start + label.length)
    }
  }
  const re = /(^|\s)(\/[\w-]+|@"[^"\n]+"|@[^\s]+)/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const tokenStart = m.index + (m[1]?.length ?? 0)
    const rawLabel = m[2] ?? ''
    // 绝对路径的 `/Users`、`/etc` 一类前缀不是斜杠命令：后面紧跟 `/`、`.` 或 `~`
    // 时按路径处理，否则气泡会把路径前半段染成引用、后半段留作普通文本。
    if (/^\//u.test(rawLabel) && /[/.~]/u.test(text[tokenStart + rawLabel.length] ?? '')) continue
    const label = rawLabel.startsWith('@"')
      ? rawLabel
      : rawLabel.replace(/[.,;:!?，。；：！？]+$/gu, '')
    if (label.length <= 1) continue
    ranges.push({ start: tokenStart, end: tokenStart + label.length, label, kind: 'plain' })
  }
  ranges.sort((a, b) => a.start - b.start
    || (a.kind === b.kind ? b.end - a.end : a.kind === 'session' ? -1 : 1))
  const parts: ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start < cursor) continue
    const { start: tokenStart, end, label, kind } = range
    if (tokenStart > cursor) parts.push(<MessageText inline key={cursor} text={text.slice(cursor, tokenStart)} />)
    const referenceKind = kind === 'session'
      ? 'session'
      : label.startsWith('@')
        ? label.endsWith('/') ? 'folder' : 'file'
        : undefined
    /** 消息记录保留完整引用，仅已暂存文件在用户气泡里省略随机前缀。 */
    const stagedLabel = referenceKind === 'file' ? stagedFileName(label) : undefined
    const displayLabel = referenceKind === undefined
      ? label
      : referenceKind === 'session'
        ? label.slice(1)
        : stagedLabel
          ?? (label.slice(1).replace(/^"|"$/gu, '').split(/[\\/]/u).filter(Boolean).at(-1) ?? label.slice(1))
    parts.push(
      <span
        key={tokenStart}
        className={css.refChip}
        data-ref-chip={referenceKind ?? 'skill'}
        title={stagedLabel === undefined ? label : displayLabel}
      >
        {referenceKind !== undefined && (
          <ReferenceIcon kind={referenceKind} size={16} className={css.refIcon} />
        )}
        {displayLabel}
      </span>,
    )
    cursor = end
  }
  if (parts.length === 0) return <MessageText text={text} />
  if (cursor < text.length) parts.push(<MessageText inline key={cursor} text={text.slice(cursor)} />)
  return <>{parts}</>
}

/** 普通、插队与发送中消息共用右侧气泡；仅已发送的内容提供正式操作。 */
function UserStyleBubble({
  content, renderMessageImages, actions, pending, pendingImageCount = 0, referenceLabels = [], relaySender, t,
}: {
  content: readonly unknown[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  /** 气泡下方的操作区，接收完整的可复制文本。 */
  actions?: (text: string) => ReactNode
  pending?: 'connectingRemote' | 'sending' | 'preparing' | 'steering'
  pendingImageCount?: number
  /** 相邻召回节点关联的会话名。 */
  referenceLabels?: readonly string[]
  /** 另一会话投递这条消息时呈现的发送方会话 id。 */
  relaySender?: string
  t: ChatViewSlotProps['t']
}): ReactNode {
  const { text, images, rest } = contentParts(content)
  const truncated = (total: number): string => t('json.truncated', { total })
  const showBubble = text !== '' || rest.length > 0 || pendingImageCount > 0
  return (
    <div
      className={css.userRow}
      data-pending-message={pending}
      data-pending-steering={pending === 'steering' || undefined}
      data-time-hover-root
    >
      <div className={css.userStack}>
        {relaySender !== undefined && (
          <div className={css.relaySender} data-relay-sender>
            {t('message.relayFrom', { session: relaySender })}
          </div>
        )}
        {renderMessageImages({ images, align: 'end' })}
        {showBubble && <ChatUserBubble>
          {pendingImageCount > 0 && <div className={css.referenceSummary}>
            {t('message.pendingImages', { count: pendingImageCount })}
          </div>}
          {projectUserText(text, referenceLabels)}
          {rest.map((block, i) => <JsonBlock key={i} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />)}
        </ChatUserBubble>}
        {referenceLabels.length > 0 && (
          <div className={css.referenceSummary}>
            {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
          </div>
        )}
      </div>
      {pending !== undefined && pending !== 'steering' && (
        <span role="status" className={css.referenceSummary}>{t(`message.${pending}`)}</span>
      )}
      {actions?.(text)}
    </div>
  )
}

/**
 * 呈现未收到接纳结果的首发回执、已领取的消息或已确认的插队消息。
 * @param props - 消息内容、阶段与图片呈现方式。
 * @returns 尚未写入对话历史的气泡；排队项不在这里渲染。
 */
export function PendingQueueBubble({ content, renderMessageImages, t, phase, pendingImageCount = 0 }: {
  content: readonly unknown[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  t: ChatViewSlotProps['t']
  phase: NonNullable<Parameters<typeof UserStyleBubble>[0]['pending']>
  pendingImageCount?: number
}): ReactNode {
  return (
    <UserStyleBubble
      content={content}
      renderMessageImages={renderMessageImages}
      pending={phase}
      pendingImageCount={pendingImageCount}
      t={t}
      {...phase !== 'steering' ? {} : { actions: text => (
        <MessageIconActions text={text} clock="start" className={css.actions} t={t} />
      ) }}
    />
  )
}

export const UserMessageNodeView = memo(function UserMessageNodeView({
  node, renderMessageImages, t,
}: ChatNodeViewProps<'user' | 'steering'>) {
  const data = node.data
  return (
    <UserStyleBubble
      content={data.content}
      renderMessageImages={renderMessageImages}
      {...data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }}
      {...data.relaySender === undefined ? {} : { relaySender: data.relaySender }}
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          time={data.time}
          clock="start"
          className={css.actions}
          t={t}
        />
      )}
    />
  )
})

/** Injected-context keyed Chat renderer. */
export const ContextMessageNodeView = memo(function ContextMessageNodeView({ node, t }: ChatNodeViewProps<'context'>) {
  const data = node.data
  return (
    <ContextInjectionRow
      content={data.content}
      source={data.source}
      provenance={data.provenance}
      form={data.form}
      t={t}
    />
  )
})

/** Automatic compaction keyed Chat renderer. */
export const CompactionNodeView = memo(function CompactionNodeView({ node, t }: ChatNodeViewProps<'compaction'>) {
  return <CompactionItem node={node.data} t={t} />
})

/** Correlated retry-chain keyed Chat renderer. */
export const RetryNodeView = memo(function RetryNodeView({ node, t }: ChatNodeViewProps<'model-retry'>) {
  const data = node.data
  return <ModelRetryItem node={data.current} active={data.current.retryState === 'scheduled'} t={t} />
})

/** Terminal turn-error keyed Chat renderer. */
export const TurnErrorNodeView = memo(function TurnErrorNodeView({
  node, retryTurn, t,
}: ChatNodeViewProps<'turn-error'>) {
  const data = node.data
  return <TurnErrorItem node={data} onRetry={() => retryTurn(data.turn)} t={t} />
})

/** Max-tokens turn-end notice keyed Chat renderer. */
export const TurnMaxTokensNodeView = memo(function TurnMaxTokensNodeView({ t }: ChatNodeViewProps<'turn-max-tokens'>) {
  return <TurnMaxTokensItem t={t} />
})

/** Explicit unknown-surface keyed Chat renderer. */
export const UnknownNodeView = memo(function UnknownNodeView({ node, t }: ChatNodeViewProps<'unknown'>) {
  const data = node.data
  return (
    <div className={css.contextRow}>
      <JsonBlock
        label={t('message.unknownSurface', { type: data.type })}
        payload={data.data}
        truncatedLabel={total => t('json.truncated', { total })}
      />
    </div>
  )
})
