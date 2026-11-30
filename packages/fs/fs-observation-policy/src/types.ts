/**
 * Vocabulary for the fs-observation-policy plugin: the minimal execution-context
 * fields used to derive an observed-state owner by narrowing the opaque `object`
 * actor the `fs/*` events carry.
 *
 * The provider vocabulary (`FsTarget`, `FsVersion`, write/edit request types) is
 * re-used from `coding-fs`; this package owns only the observed-state
 * owner structure on top of it.
 *
 * @module coding-fs-observation-policy/types
 */

/**
 * Minimal structural view of a tool execution the policy plugin needs to derive
 * an observed-state owner. `coding-tools`' `ToolExecution` contains
 * these fields, so the tool passes its `exec` straight through as the opaque
 * `object` actor on the `fs/*` events; this plugin narrows that actor to
 * `FsObservationActor` without importing `dsh-tools`, `dsh-agent`, or `dsh-session`.
 *
 * The owner is `agent.session` when present. It is treated as an opaque object
 * identity (a `WeakMap` key); this package never reads any of its fields.
 */
export interface FsObservationActor {
  /** The agent on whose behalf the call runs, when there is one. */
  agent?: {
    /** The session that owns observed-file state, used as an opaque key. */
    session?: object
  }
}

/**
 * shell 工具参数里本插件关心的字段：命令原文、工作目录，以及两种「输出不在本次结果里」
 * 的执行方式。用到的只是这几个字段，因此按结构窄化，不导入 shell 工具包。
 */
export interface ShellReadArguments {
  /** 命令原文；只有整条命令是一条读命令时才参与识别。 */
  readonly command: string
  /** 显式工作目录；相对路径以调用会话的工作区为基准。 */
  readonly workdir?: string
  /** 后台执行时内容要另外用 `job_output` 读取，模型此刻还没看到。 */
  readonly run_in_background?: boolean
  /** 交互式终端同理：输出要另外读取。 */
  readonly tty?: boolean
}
