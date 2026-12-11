import { memo, useMemo } from 'react'
import type { ChatNodeViewProps, TurnTailOwnerProps } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, useTurnData, openFile, openBrowserUrl, renderMessageImages, fileMentions, t,
}: ChatNodeViewProps<'assistant-step'>) {
  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner),
    [fileMentions, owner],
  )
  return (
    <AssistantMarkdown
      blocks={data.blocks}
      streaming={data.status === 'running'}
      interrupted={data.status === 'interrupted'}
      renderMessageImages={renderMessageImages}
      mentions={mentions}
      onOpenUrl={openBrowserUrl}
      t={t}
    />
  )
})

/** 外部文本复用助手正文，不构造本地步骤或用量。 */
export const ExternalMessageNodeView = memo(function ExternalMessageNodeView({
  node, openBrowserUrl, renderMessageImages, t,
}: ChatNodeViewProps<'external-message'>) {
  return (
    <AssistantMarkdown
      blocks={node.data.blocks}
      streaming={node.data.status === 'running'}
      interrupted={node.data.status === 'interrupted'}
      renderMessageImages={renderMessageImages}
      onOpenUrl={openBrowserUrl}
      t={t}
    />
  )
})
