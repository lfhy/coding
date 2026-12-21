/** ACP 渠道目录和按会话启动的协议进程。管理操作按程序隔离，不共享模型、凭据或进程。 */
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { connectAcpSession, type AcpConnectOptions, type AcpSession } from 'coding-acp-client'
import AcpExecutionProvider, { type AcpExecutionConfig, type AcpExecutionConnector } from 'coding-acp-execution'
import { detectSystemCli, resolveSystemCliExecutable, type ManagedInstaller } from 'coding-acp-managed-install'
import { writeFileAtomic } from 'coding-atomic-write'
import { remoteWorkspacePathSync } from 'coding-subprocess'
import type {} from 'coding-attachment'
import type {} from 'coding-user-approval'
import { negotiatedChannel, readChannel, type SavedChannel } from './channel.ts'
import type { Config } from './index.ts'
import { profileEnvironment } from './profile.ts'
import { ensureInstallRoot, privateDirectory, rootExists } from './storage.ts'
import type { AcpChannelOptions, AcpManagedProgram } from './types.ts'

const require = createRequire(import.meta.url)
const LABELS = { codex: 'Codex', opencode: 'OpenCode' }
type Cli = { executable: string; version: string }
type Conversation = Parameters<AcpExecutionConnector['connect']>[0]

/**
 * 仅解析应用自身依赖的适配器，绝不回退到 PATH 中同名命令。
 * @returns 可用的适配器入口绝对路径。
 */
export function codexAcpPath(): string | undefined {
  try {
    const path = require.resolve('@agentclientprotocol/codex-acp')
    return isAbsolute(path) ? path : undefined
  } catch {
    return undefined
  }
}

/** 单一执行提供方按渠道身份分发，切换程序无需替换全局服务。 */
export class AcpChannels {
  readonly saved = new Map<AcpManagedProgram, SavedChannel>()
  readonly restored: Promise<void>

  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly installer: ManagedInstaller,
    private readonly lifetime: AbortSignal,
    private readonly programs: readonly AcpManagedProgram[],
  ) {
    const fiber = ctx.plugin(AcpExecutionProvider, this.execution())
    this.restored = fiber.await().then(async () => {
      if (await rootExists(config.root) !== 'ready') return
      for (const program of programs) {
        try {
          const saved = await readChannel(this.file(program), program)
          if (saved && !lifetime.aborted) this.saved.set(program, saved)
        } catch {
          ctx.logger.warn('ACP 渠道记录无法读取，请重新连接 ' + LABELS[program])
        }
      }
      if (this.saved.size) ctx.emit('acp/channels-updated')
    })
  }

  private file(program: AcpManagedProgram): string {
    return join(this.config.root, program === 'codex' ? 'channel.json' : 'opencode-channel.json')
  }

  /**
   * 关闭指定程序的所有关联会话，保留用户配置与其他程序的连接。
   * @param program 目标程序。
   * @returns 渠道从目录移除、关联进程已关闭。
   */
  async disconnect(program: AcpManagedProgram): Promise<void> {
    await this.restored
    const old = this.saved.get(program)
    if (!old) return
    await privateDirectory(this.config.root)
    await rm(this.file(program), { force: true })
    this.saved.delete(program)
    this.ctx.emit('acp/channels-updated')
    await this.ctx.get('acpExecution')?.closeChannel?.(old.info.connectionId, false)
  }

  /**
   * 在私有目录完成协议握手。候选版本可在提交安装指针前先验证旧配置是否可用。
   * @param options 程序、来源与独立配置选择。
   * @param signal 控制面取消信号。
   * @param candidate 尚未发布的受管候选程序。
   * @returns 仅包含公开模型和配置选择的渠道。
   */
  async discover(options: AcpChannelOptions, signal: AbortSignal, candidate?: Cli): Promise<SavedChannel> {
    await this.restored
    signal.throwIfAborted()
    await ensureInstallRoot(this.config.root)
    const { session, version } = await this.open(options, this.config.root, signal, candidate)
    try { return negotiatedChannel(session, options, version) }
    finally { await session.close() }
  }

  /**
   * 握手成功后再替换持久目录。原配置仍在使用的执行进程在当前轮次结束后退出。
   * @param saved 验证完成的渠道。
   * @returns 磁盘和运行时均已发布。
   */
  async publish(saved: SavedChannel): Promise<void> {
    const { program, connectionId } = saved.info
    const previous = this.saved.get(program)
    await privateDirectory(this.config.root)
    await writeFileAtomic(this.file(program), JSON.stringify(saved) + '\n', { mode: 0o600 })
    this.saved.set(program, saved)
    this.ctx.emit('acp/channels-updated')
    if (previous) {
      await this.ctx.get('acpExecution')?.closeChannel?.(previous.info.connectionId, previous.info.connectionId === connectionId)
    }
  }

  private find(connectionId: string): SavedChannel | undefined {
    return [...this.saved.values()].find(saved => saved.info.connectionId === connectionId)
  }

  private execution(): AcpExecutionConfig {
    const ctx = this.ctx
    return {
      connector: {
        channels: () => this.programs.flatMap((program) => {
          const saved = this.saved.get(program)
          if (!saved) return []
          return [{ connectionId: saved.info.connectionId, name: LABELS[program] + ' · ACP',
            models: saved.info.models, images: saved.images }]
        }),
        connect: input => this.openConversation(input),
      },
      resolveImage: async (attachment, signal) => {
        const store = ctx.get('attachments')
        if (!store) throw new Error('ACP 图片不可用')
        const { data } = await store.readImage(attachment, signal)
        return { type: 'image', mimeType: attachment.mediaType, data: Buffer.from(data).toString('base64') }
      },
      requestPermission: async (request, signal, agent, target) => {
        const once = request.options.find(item => item.kind === 'allow_once')
        const reject = request.options.find(item => item.kind === 'reject_once')
        const approval = ctx.get('approval')
        const saved = this.find(target.connectionId)
        if (!once || !approval || !saved) return reject?.optionId
        const program = saved.info.program
        const title = request.toolCall.title?.replace(/\s+/gu, ' ').trim().slice(0, 240)
        const decision = await approval.request({ agent, signal, toolName: program + '_acp',
          reason: LABELS[program] + ' ACP 请求执行 ' + (title || '外部操作') })
        return decision === 'allowed-once' && !signal.aborted && this.find(target.connectionId) === saved
          ? once.optionId : reject?.optionId
      },
    }
  }

  private async openConversation(input: Conversation) {
    const { agent, target, signal } = input
    const saved = this.find(target.connectionId)
    if (!saved || !saved.info.models.some(item => item.id === target.modelId) || target.reasoningEffort !== undefined) {
      throw new Error('ACP 渠道或模型不可用')
    }
    const cwd = agent.session.header.cwd
    if (!cwd || !isAbsolute(cwd)) throw new Error('ACP 需要本地工作区')
    const previous = agent.session.events.findLast(event => event.type === 'acp/prompt')
    if (previous && (previous.data.connectionId !== target.connectionId || previous.data.modelId !== target.modelId)) {
      throw new Error('ACP 会话目标不同')
    }
    const { session } = await this.open({ ...saved.info, profile: saved.profile }, cwd, signal, undefined, input,
      previous?.data.remoteSessionId)
    return { session }
  }

  private async open(
    options: AcpChannelOptions, cwd: string, signal: AbortSignal, candidate?: Cli, input?: Conversation, sessionId?: string,
  ): Promise<{ session: AcpSession; version: string }> {
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess) throw new Error('ACP 子进程不可用')
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.config.connectTimeoutMs)
    const timed = AbortSignal.any([controller.signal, signal, this.lifetime])
    try {
      const cli = candidate ?? await this.resolveCli(options, timed)
      const env = await profileEnvironment(this.config.root, options)
      const codex = options.program === 'codex'
      const adapter = codex ? codexAcpPath() : undefined
      if (codex && !adapter) throw new Error('Codex 适配器不可用')
      if (codex) env.CODEX_PATH = cli.executable
      const callbacks: Pick<AcpConnectOptions, 'onUpdate' | 'requestPermission'> = input ? {
        requestPermission: input.requestPermission,
        onUpdate(notification) {
          // 计划、思考、用量和外部工具事件不属于本地助手正文。
          if (notification.update.sessionUpdate === 'agent_message_chunk') input.onUpdate(notification)
        },
      } : {}
      const session = await connectAcpSession({
        ...callbacks,
        ...sessionId === undefined ? {} : { sessionId },
        spawn: (spec) => {
          if (remoteWorkspacePathSync(spec.cwd, process.cwd())) throw new Error('ACP 需要本地工作区')
          return subprocess.spawn(spec)
        },
        spawnSpec: {
          argv: adapter ? [this.config.nodePath, adapter]
            : [cli.executable, 'acp', '--hostname', '127.0.0.1', '--port', '0', '--mdns=false', '--pure'],
          cwd, env, signal: timed, graceMs: 10_000,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16 * 1024 } },
        },
        ...codex ? { clientCapabilities: { auth: { _meta: { gateway: true } } } } : {},
      })
      try {
        if (input && negotiatedChannel(session, options, cli.version).info.currentModel !== input.target.modelId) {
          await session.setModel('model', input.target.modelId)
        }
        timed.throwIfAborted()
        return { session, version: cli.version }
      } catch (error) {
        await session.close()
        throw error
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 解析用于连接、登录和登录状态查询的同一来源的 CLI。
   * @param options 用户选定的程序和来源。
   * @param signal 终止本机探测的信号。
   * @returns Host 确认的可执行文件与版本，不向浏览器返回路径。
   */
  async resolveCli({ program, source }: AcpChannelOptions, signal: AbortSignal): Promise<Cli> {
    if (source === 'system') {
      const status = await detectSystemCli(program, signal, this.config.nodePath)
      if (status.state === 'installed') {
        const executable = await resolveSystemCliExecutable(program, signal)
        if (executable) return { executable, version: status.version }
      }
    } else {
      const status = await this.installer.status(program, signal)
      if (status.state === 'ready' && status.program === program) return status
    }
    throw new Error('所选 ACP 程序不可用')
  }
}
