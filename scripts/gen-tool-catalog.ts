/**
 * Generate `docs/tool-catalog.md` from schemas collected by booting each tool
 * plugin. Runtime registration is the source of truth for computed schemas;
 * the manifest is checked against every on-disk `tool-*` package. `--check`
 * verifies the committed artifact. Rationale and ownership live in
 * ``.
 */

import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { type ToolSchema } from 'coding-llm'
import AgentRegistry from 'coding-agent'
import type { Agent } from 'coding-agent'
import { createScope } from 'coding-scope'
import { dshHomePath } from 'coding-home-paths'
import SessionStore, { SessionId } from 'coding-session'
import SessionProjectionRegistry from 'coding-session-projection'
import SqliteSessionQueryEngine from 'coding-session-query-sqlite'
import GoalService from 'coding-goal'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime, { type Config as ToolsConfig } from 'coding-tools'
import LocalBashExecutor from 'coding-bash-local'
import * as BashEnvPlugin from 'coding-shell-env'
import { PwshLocalExecutor } from 'coding-pwsh-local'
import LocalSubprocessRuntime from 'coding-subprocess-local'
import LocalFileSystem from 'coding-fs-local'
import { AttachmentStore } from 'coding-attachment'
import type { ImageAttachmentLimits, ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment } from 'coding-attachment'
import BrowserUseService from 'coding-browser'
import type { BrowserCapture, BrowserCommand, BrowserExpectedTarget, BrowserHumanCommand, BrowserSessionState } from 'coding-browser'
import EgoBrowserHost from 'coding-browser-ego-host'
import LocalMemory from 'coding-memory-local'
import * as ToolMemory from 'coding-tool-memory'
import * as ToolMcpConfig from 'coding-tool-mcp-config'
import UserQuestionService from 'coding-user-questions'
import ApprovalService from 'coding-user-approval'
import PlanModeController from 'coding-plan-mode'
import WebRuntime from 'coding-web'
import * as WebSearchExa from 'coding-web-search-exa'
import * as WebFetchLocal from 'coding-web-fetch-http'
import SubagentRuntime from 'coding-subagent'
import type { SubagentProvider, SubagentReportDelivery } from 'coding-subagent'
import * as ToolSubagentControl from 'coding-tool-subagent-control'
import * as ToolSubagentListAgents from 'coding-tool-subagent-control/list-agents'
import * as ToolSubagentWaitAgent from 'coding-tool-subagent-control/wait-agent'
import * as ToolSubagentReport from 'coding-tool-subagent-report'
import SkillRegistry from 'coding-skill'
import * as SkillFileSystem from 'coding-skill-filesystem'
import LocalJobRegistry from 'coding-jobs-local'
import * as ToolAskUser from 'coding-tool-ask-user'
import { ComputerUseService, resolveConfig } from 'coding-computer-use'
import * as ToolComputerUse from 'coding-tool-computer-use'
import { createComputerUseTools } from 'coding-tool-computer-use'
import * as ToolBrowser from 'coding-tool-browser'
import * as ToolBrowserEgo from 'coding-tool-browser-ego'
import * as ToolBash from 'coding-tool-bash'
import * as ToolPwsh from 'coding-tool-pwsh'
import * as ToolBashPersistent from 'coding-tool-bash-persistent'
import * as ToolPwshPersistent from 'coding-tool-pwsh-persistent'
import CordisHostRunner from 'coding-cordis-host-runner'
import * as ToolCordis from 'coding-tool-cordis'
import * as ToolFs from 'coding-tool-fs'
import * as ToolApplyPatch from 'coding-tool-apply-patch'
import * as ToolFsSearch from 'coding-tool-fs-search'
import * as ToolStrReplaceEditor from 'coding-tool-str-replace-editor'
import TerminalSessionService from 'coding-terminal'
import * as ToolPty from 'coding-tool-terminal'
import * as ToolRemoteHost from 'coding-tool-remote-host'
import * as ToolGoal from 'coding-tool-goal'
import * as ToolImageGen from 'coding-tool-image-gen'
import * as ToolNotesTabs from 'coding-tool-notes-tabs'
import * as ToolPpt from 'coding-tool-ppt'
import * as ToolSchedule from 'coding-schedule'
import Lsp from 'coding-lsp'
import * as ToolLsp from 'coding-tool-lsp'
import * as ToolSkill from 'coding-tool-skill'
import * as ToolSessionControl from 'coding-tool-session-control'
import * as ToolSessionQuery from 'coding-tool-session-query'
import * as ToolTasks from 'coding-tool-jobs'
import type TeamService from 'coding-experimental-agent-team'
import * as ToolTeam from 'coding-experimental-tool-agent-team'
import * as ToolTodo from 'coding-tool-todo'
import * as ToolStatus from 'coding-tool-status'
import * as ToolContextCompact from 'coding-tool-context-compact'
import CompactionEngine from 'coding-compaction'
import * as ToolSubagent from 'coding-tool-subagent'
import * as ToolWeb from 'coding-tool-web'
import VmWorkflowEngine from 'coding-workflow-worker-thread'
import * as ToolRalph from 'coding-tool-ralph'
import * as ToolWorkflow from 'coding-tool-workflow'
import { githubSlug } from './markdown.ts'

/** Attachment seam marker that makes the attachments-conditional `read_image` schema harvestable. */
class CatalogAttachmentStore extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = Object.freeze({
    maxImageBytes: 1,
    maxImagesPerMessage: 1,
    maxMessageImageBytes: 1,
    maxImagePixels: 1,
    maxImageDimension: 1,
    mediaTypes: Object.freeze(['image/png'] as const),
  })

  override validateImage(_input: SaveImageAttachment): Promise<void> {
    return Promise.reject(new Error('gen-tool-catalog: attachment validation is unreachable during schema harvest'))
  }

  override saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    return Promise.reject(new Error('gen-tool-catalog: attachment writes are unreachable during schema harvest'))
  }

  override readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return Promise.reject(new Error('gen-tool-catalog: attachment reads are unreachable during schema harvest'))
  }
}

/** 仅提供注册所需服务；目录采集不得启动真实浏览器。 */
class CatalogBrowserUseService extends BrowserUseService {
  override acquireOperation(_sessionId: SessionId, _signal: AbortSignal): Promise<() => void> {
    return Promise.reject(new Error('gen-tool-catalog: browser acquisition is unreachable during schema harvest'))
  }

  override operationActive(_sessionId: SessionId): boolean { return false }

  override execute(_sessionId: SessionId, _command: BrowserCommand, _signal: AbortSignal,
    _expectedTarget?: BrowserExpectedTarget): Promise<BrowserCapture> {
    return Promise.reject(new Error('gen-tool-catalog: browser execution is unreachable during schema harvest'))
  }

  override state(_sessionId: SessionId): BrowserSessionState | undefined { return undefined }

  override control(_sessionId: SessionId, _command: BrowserHumanCommand,
    _signal: AbortSignal): Promise<BrowserSessionState | undefined> {
    return Promise.reject(new Error('gen-tool-catalog: browser control is unreachable during schema harvest'))
  }

  override latest(_sessionId: SessionId): BrowserCapture | undefined { return undefined }

  override closeSession(_sessionId: SessionId): Promise<void> {
    return Promise.reject(new Error('gen-tool-catalog: browser closing is unreachable during schema harvest'))
  }
}

/**
 * Computer Use 的 schema 采集替身：只提供 `ctx.computerUse` 这个键，
 * 任何真正到达 native helper 的调用都是采集期的缺陷，因此一律拒绝。
 */
class CatalogComputerUseService extends ComputerUseService {
  constructor(ctx: Context) {
    super(ctx, undefined as never, resolveConfig({ enabled: true }))
  }

  override listApps(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: app discovery is unreachable during schema harvest'))
  }

  override observe(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: observation is unreachable during schema harvest'))
  }

  override confirm(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: confirmation is unreachable during schema harvest'))
  }

  override act(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: UI input is unreachable during schema harvest'))
  }
}

/**
 * 压缩 seam 的 schema 采集替身：工具 schema 只取决于 seam 的方法签名，
 * 采集期绝不写入会话，因此四个入口一律拒绝。
 */
class CatalogCompactionEngine extends CompactionEngine {
  override compactIfNeeded(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: compaction writes are unreachable during schema harvest'))
  }

  override compactContext(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: compaction writes are unreachable during schema harvest'))
  }

  override compactNow(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: compaction writes are unreachable during schema harvest'))
  }

  override compactRegion(): Promise<never> {
    return Promise.reject(new Error('gen-tool-catalog: compaction writes are unreachable during schema harvest'))
  }
}

const root = resolve(import.meta.dirname, '..')
const OUT = 'docs/tool-catalog.md'

/**
 * Register the descriptor needed to mount schema-producing consumers. Declares
 * the full capability set of the shipped in-process providers so consumers
 * mount under their shipped defaults (tool-subagent's default numeric maxDepth
 * requires `depthLimit`).
 */
function registerCatalogSubagentProvider(ctx: Context, name: string): void {
  const provider: SubagentProvider = {
    name,
    capabilities: { outputSchema: true, depthLimit: true, toolFilter: true, persona: true },
    inheritsParentContext: false,
    start: () => Promise.reject(new Error('tool-catalog provider cannot start a child')),
    // Declared so consumers configured for continuable background mode mount.
    prepareContinuable: () => Promise.reject(new Error('tool-catalog provider cannot prepare a child')),
  }
  ctx.subagents.registerProvider(provider)
}

/** Minted child-scope keys for packages whose tools are never global. */
const catalogChildScopes = new WeakMap<Context, Agent>()

/**
 * Install one scope-local tool package into an agent-like child scope for
 * schema harvest, without starting a model, Agent loop, or persistence backend.
 * @param ctx - catalog context owning the scope.
 * @param mountScoped - package installer for the scoped context.
 * @param key - agent-like scope key exposed to the package's scope selector.
 * @param inject - services the package installer must await before mounting.
 */
async function mountCatalogChildScope(
  ctx: Context,
  mountScoped: (childCtx: Context) => void,
  key: Agent = { id: SessionId('tool-catalog-child') } as Agent,
  inject: string[] = ['tools', 'systemPrompt', 'subagents'],
): Promise<void> {
  await ctx.plugin(Object.assign((inner: Context) => {
    mountScoped(createScope(inner, key).ctx)
  }, { inject }))
  catalogChildScopes.set(ctx, key)
}

/**
 * Tool package plus its hand-maintained boot recipe. The caller mounts the
 * prompt and registry; each recipe supplies only package-specific seams and
 * config, while `dir` participates in the completeness check.
 */
export interface ToolPackage {
  /** The npm package name, used as the catalog section heading. */
  pkg: string
  /** The `packages/<group>/<dir>` leaf name — matched by the completeness guard. */
  dir: string
  /**
   * Repo-relative implementation source linked per harvested tool. Packages
   * whose tools share one plugin may use a string; split plugins map each tool
   * name to its own source.
   */
  source: string | Readonly<Record<string, string>>
  /** Services or owning runtimes the package requires at execution time. */
  requires: string[]
  /** Session events or other visible state the tools write or affect. */
  writes: string[]
  /** Additional model-visible names shipped by example/app config. */
  shippedNames?: string[]
  /** Plug the injected seams + the tool plugin onto a context that already
   * carries `systemPrompt` + `tools`. */
  mount: (ctx: Context) => Promise<void>
  /** Agent-like scope key whose tool view is catalogued instead of the global view. */
  scope?: (ctx: Context) => Agent
  /**
   * Config for the caller's `ToolRuntime` mount. The registry itself ships a
   * model-facing tool (`run_code`, registered under a non-native `mode`), so
   * ITS catalog entry boots the registry in the mode that exposes it;
   * every other entry uses the default (native) registry.
   */
  toolsConfig?: ToolsConfig
  /**
   * A deployment note rendered after the package's tools, for a fact that
   * booting the package alone cannot show. The registered tool NAME can be a
   * load-time config (`tool-subagent`'s `toolName`), so one package may appear
   * under several names across deployments — the boot yields the package
   * DEFAULT, and this note records the shipped alternatives the model sees.
   */
  note?: string
}

/**
 * The boot manifest: every shipped tool package (a `tool-*` leaf under
 * `packages/`). Ordered by package name (the render order); the completeness
 * guard proves it is exhaustive against the on-disk glob.
 */
const TOOL_PACKAGES: ToolPackage[] = [
  {
    pkg: 'coding-tool-mcp-config',
    dir: 'tool-mcp-config',
    source: 'packages/mcp/tool-mcp-config/src/index.ts',
    requires: ['ctx.tools', 'ctx.mcpManager'],
    writes: ['tool/call', 'persistent MCP settings and credential references', 'tool/result'],
    async mount(ctx) {
      ctx.provide('mcpManager', {
        list: () => [],
        upsert: () => Promise.reject(new Error('tool catalog MCP manager is inert')),
        remove: () => Promise.reject(new Error('tool catalog MCP manager is inert')),
        importJson: () => Promise.reject(new Error('tool catalog MCP manager is inert')),
      } as never)
      await ctx.plugin(ToolMcpConfig)
    },
    note: 'The live Host implementation is coding-mcp-manager. Catalog collection uses an inert manager because schema registration never mutates settings or starts an MCP process.',
  },
  {
    pkg: 'coding-tool-memory',
    dir: 'tool-memory',
    source: 'packages/memory/tool-memory/src/index.ts',
    requires: ['ctx.tools', 'ctx.memory'],
    writes: ['tool/call', 'tool/result for project-scoped memory reads and writes'],
    async mount(ctx) {
      await ctx.plugin(LocalMemory, { root: process.env.DSH_TOOL_CATALOG_MEMORY_ROOT ?? dshHomePath('memory') })
      await ctx.plugin(ToolMemory)
    },
    note:
      'The memory tools take no path: the owning session decides which project '
      + 'they read and write, and each call resolves it from the session cwd.',
  },
  {
    pkg: 'coding-tool-ask-user',
    dir: 'tool-ask-user',
    source: 'packages/interaction/tool-ask-user/src/index.ts',
    requires: ['ctx.tools', 'ctx.userQuestions'],
    writes: ['tool/call', 'tool/result after a UI/provider answers the question'],
    async mount(ctx) {
      await ctx.plugin(UserQuestionService)
      await ctx.plugin(ToolAskUser)
    },
    note:
      'ask_user_question pauses the tool call until the active UI provider returns a human answer.',
  },
  {
    pkg: 'coding-tool-browser',
    dir: 'tool-browser',
    source: 'packages/browser/tool-browser/src/index.ts',
    requires: ['ctx.tools', 'ctx.browserUse', 'ctx.attachments', 'ctx.approval and a calling Agent at execution time'],
    writes: ['tool/call', 'durable attachment on screenshot', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(CatalogBrowserUseService)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ApprovalService)
      await ctx.plugin(ToolBrowser)
    },
    note:
      'Each operation is bound to the active tab and session revision. Full access with approval prompts disabled proceeds directly; otherwise only allowed-once approval proceeds if that target remains current. A remote workspace is rejected. Only explicit screenshots save a PNG attachment and render an image block. The browser provider owns URL/network policy and session tab lifetime.',
  },
  {
    pkg: 'coding-tool-browser-ego',
    dir: 'tool-browser-ego',
    source: 'packages/browser/tool-browser-ego/src/index.ts',
    requires: ['ctx.tools', 'ctx.egoBrowser', 'ctx.attachments', 'ctx.approval and a calling Agent at execution time'],
    writes: ['tool/call', 'durable screenshot or recording sheet attachment', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(EgoBrowserHost)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ApprovalService)
      await ctx.plugin(ToolBrowserEgo)
    },
    note:
      'The default Web and desktop browser tools use session-scoped ego-lite pages. Each browser_* call checks session sandbox and approval. browser_screenshot returns a still image and browser_record returns a single timestamped grid of viewport frames. Both persist one image attachment. A remote workspace can still browse, but upload and local file navigation are refused there and a screenshot or download destination falls back to a Host temporary file.',
  },
  {
    pkg: 'coding-tool-computer-use',
    dir: 'tool-computer-use',
    source: 'packages/computer-use/tool-computer-use/src/index.ts',
    requires: ['ctx.tools', 'ctx.skills', 'ctx.computerUse and a calling Agent at execution time'],
    writes: ['tool/call', 'tool/result', 'workspace screenshot Artifact on request', 'one computer_use_state read/control lease decision after an approval or a configured grant'],
    async mount(ctx) {
      await ctx.plugin(CatalogComputerUseService)
      await ctx.plugin(ToolComputerUse)
      // 执行工具只在 Agent 加载 Skill 之后按 agent 暴露；目录仍要登记它们的 schema，
      // 因此在采集期把它们注册到全局视图，串行地照实记录。
      for (const definition of createComputerUseTools(ctx.computerUse)) ctx.tools.register(definition)
    },
    note:
      'The only globally visible tool is computer_use_activate; loading the Skill replaces it with the execution vocabulary for that Agent alone. Every action binds to a fresh observation, so a stale element index fails closed, and a coordinate target is only accepted after a screenshot delivered the raster it was chosen from. Accessibility actions are preferred over pointer input, and pointer input is routed to the selected process instead of the global cursor.',
  },
  {
    pkg: 'coding-tools',
    dir: 'tools',
    source: 'packages/core/tools/src/code-mode.ts',
    requires: ['ctx.tools', 'ctx.codeRuntime (execution time)', 'ctx.systemPrompt'],
    writes: ['tool/call', 'one tool/code-dispatch-start + tool/code-dispatch pair per bridged sub-call', 'tool/result'],
    // The registry's OWN tool: run_code exists only under a non-native mode
    // (the registry registers it in its constructor; the code runtime is read
    // at assembly/execution time, so the schema harvest needs none mounted).
    toolsConfig: { mode: 'code' },
    async mount() {},
    note:
      'Owned by the tool registry as a reserved transport outside filterable capability layers under `mode: code` / `mode: both` (see the Code Mode design record). Under `code` it is the registry\'s only wire contribution; the other visible capabilities are declared in a generated SDK section in the loaded runtime\'s language, and a program calls them through bindings scheduled under the native concurrency contract (submission-ordered starts and policy; concurrency-safe bodies overlap up to `maxParallelSubCalls`) that re-enter the complete guarded tool pipeline and link each nested execution to this outer result.',
  },
  {
    pkg: 'coding-plan-mode',
    dir: 'plan-mode',
    source: 'packages/plan/plan-mode/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.userQuestions (execution time, opportunistic)'],
    writes: ['tool/call', 'plan/mode inactive on an approved review', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(PlanModeController, { section: 'Tool catalog schema harvest.' })
    },
    note:
      'exit_plan_mode stays in the model-facing schema while planning is inactive so transitions add no tool-catalog churn on top of the plan-policy change. Its execute path rejects calls outside plan mode; in plan mode it presents the plan over the user-questions seam (approve / keep planning with feedback), and approval logs plan mode inactive at the step boundary.',
  },
  {
    pkg: 'coding-tool-bash',
    dir: 'tool-bash',
    source: 'packages/shell/tool-bash/src/index.ts',
    requires: ['ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(LocalBashExecutor)
      await ctx.plugin(ToolBash)
    },
    note:
      'The bash tool is the model-facing consumer of the bash executor seam. A `run_in_background` run registers with the generic `ctx.jobs` runtime and is collected/stopped through the `job_*` tools from `coding-tool-jobs`; the `enableRunInBackground` config (default true) removes the parameter entirely when disabled.',
  },
  {
    pkg: 'coding-tool-pwsh',
    dir: 'tool-pwsh',
    source: 'packages/shell/tool-pwsh/src/index.ts',
    requires: ['ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The pwsh tool consumes the bash executor seam; the schema harvest
      // mounts the pwsh-local implementation so the inject resolves without
      // executing anything (registration never spawns a process).
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(PwshLocalExecutor)
      await ctx.plugin(ToolPwsh)
    },
    note:
      'The pwsh tool is the PowerShell-dialect consumer of the bash executor seam for Windows compositions (a PowerShell executor such as `coding-pwsh-local` backs `ctx.shell`); it mirrors the bash tool call-for-call minus sandbox controls — `run_in_background` runs register with the generic `ctx.jobs` runtime and are collected/stopped through the `job_*` tools, and the managed `DSH_*` environment comes from `coding-shell-env`. Each call runs in a fresh process (no persistent PTY session), with native `C:\\...` paths and `$env:NAME` variables.',
  },
  {
    pkg: 'coding-tool-cordis',
    dir: 'tool-cordis',
    source: 'packages/extensions/tool-cordis/src/index.ts',
    requires: ['ctx.tools', 'ctx.dynamicCordisRunner'],
    writes: ['tool/call', 'tool/result', 'process-local dynamic package lifecycle'],
    async mount(ctx) {
      await ctx.plugin(CordisHostRunner)
      await ctx.plugin(ToolCordis)
    },
    note:
      'Not in any shipped tree (a deliberate opt-in — dynamic package code reaches the real runtime, see ). The toolset injects `ctx.dynamicCordisRunner` from `coding-cordis-host-runner`, which owns the definition registry and the vm sandbox; a composition missing it never activates the tools. A running package may register ADDITIONAL model-visible tools until it is stopped, undefined, or DSH restarts; a full changed request header logs those tool-set changes.',
  },
  {
    pkg: 'coding-tool-bash-persistent',
    dir: 'tool-bash-persistent',
    source: 'packages/shell/tool-bash-persistent/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolBashPersistent)
    },
    note:
      'One owner-isolated persistent bash tool; deployment composition supplies the PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: 'coding-tool-pwsh-persistent',
    dir: 'tool-pwsh-persistent',
    source: 'packages/shell/tool-pwsh-persistent/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPwshPersistent)
    },
    note:
      'One owner-isolated persistent pwsh tool, the Windows counterpart of the persistent bash tool; deployment composition supplies a pwsh-dialect PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: 'coding-tool-str-replace-editor',
    dir: 'tool-str-replace-editor',
    source: 'packages/fs/tool-str-replace-editor/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs'],
    writes: ['tool/call', 'fs/observed after view presence/absence, edit absence, or successful mutation', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(ToolStrReplaceEditor)
    },
    note:
      'Standalone view/create/unique literal replace/line insert tool over the filesystem seam; it composes with any shell or terminal API.',
  },
  {
    pkg: 'coding-tool-fs',
    dir: 'tool-fs',
    source: 'packages/fs/tool-fs/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs', 'ctx.systemPrompt', 'ctx.attachments (read_image registration)', 'ctx.llm + an image-capable route (read_image execution)'],
    writes: ['tool/call', 'fs/write-intent or fs/edit-intent for mutations', 'fs/observed after read presence/absence or successful file operation', 'durable attachment (read_image)', 'tool/result'],
    async mount(ctx) {
      // The tool needs `fs`; the bare provider is sufficient because policy
      // changes behavior, not schema shape. The catalog seam marker opts into
      // the attachments-conditional read_image schema without attachment I/O.
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ToolFs)
    },
    note:
      'The read-before-write/edit policy is added by `coding-fs-observation-policy` (an `fs/*` event-gate plugin, no schema change); a deployment that loads these tools is expected to also load it. `read_image` is not registered without `ctx.attachments`; its schema is route-independent, and execution refuses unless the exact routed model declares image input.',
  },
  {
    pkg: 'coding-tool-apply-patch',
    dir: 'tool-apply-patch',
    source: 'packages/fs/tool-apply-patch/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs', 'ctx.systemPrompt'],
    writes: ['tool/call', 'fs/write-intent or fs/edit-intent', 'fs/observed after successful mutation', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(ToolApplyPatch)
    },
    note:
      'Codex-style patch envelope over the filesystem seam. Add File and Update File are supported; Delete File and Move to are explicitly rejected because deletion belongs to `delete_file` and the filesystem service has no rename primitive.',
  },
  {
    pkg: 'coding-tool-fs-search',
    dir: 'tool-fs-search',
    source: 'packages/fs/tool-fs-search/src/index.ts',
    requires: ['ctx.tools', 'ctx.subprocess', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tools inject `subprocess` (search spawns the packaged ripgrep
      // binary through the seam, not ctx.fs); registration itself never
      // spawns, so the real local service is inert here. `ctx.spillStore` is
      // optional (read via ctx.get) and does not affect the schemas, so no
      // spill backend is mounted.
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
    },
    note:
      'glob and grep are unconditional discovery tools that spawn the packaged ripgrep binary (`@vscode/ripgrep`) through ctx.subprocess as ordinary foreground calls (never background jobs) — no host `rg` install and no shell layer. The catalog uses `sampleOverCapGlobResults: true`; deployments must choose that behavior explicitly. Capped results save the complete formatted list through the optional ctx.spillStore backend; returned locators are follow-up-readable/searchable when the backend exposes local paths in co-located deployments.',
  },
  {
    pkg: 'coding-tool-terminal',
    dir: 'tool-terminal',
    source: 'packages/terminal/tool-terminal/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'ctx.systemPrompt', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPty)
    },
    note:
      'The six terminal tools are opt-in and complement one-shot shell/filesystem tools. `terminal_send(run_in_background: true)` registers with `ctx.jobs`; TUI, named key sequences, BEL, resize, auto-start, and cross-agent sharing are absent from the schema.',
  },
  {
    pkg: 'coding-tool-remote-host',
    dir: 'tool-remote-host',
    source: 'packages/subprocess/tool-remote-host/src/index.ts',
    requires: ['ctx.tools', 'ctx.shell', 'the desktop SSH profile file for the host list'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // 目录采集只读 schema，不执行命令：执行器用替身满足 inject，主机档案在调用时才读。
      ctx.provide('shell', {
        resolve: () => ({ command: '', workdir: '/', timeoutMs: 1, stdoutMaxBytes: 1 }),
        run: () => Promise.resolve({ exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 1, stdout: { text: '', truncated: false }, stderr: { text: '', truncated: false } }),
      } as never)
      await ctx.plugin(ToolRemoteHost)
    },
    note:
      'Both tools are host-scoped: `remote_host_list` reads the desktop SSH profile file (`$DSH_HOME/ssh_config.yaml` — the local host plus every saved SSH host, the same list as the terminal page), and `remote_host_exec` runs one bounded command through ctx.shell, so an SSH host\'s marker routes the command to that host instead of the Node Host. A missing profile file lists the local host only. The catalog collects schemas with an inert shell executor and no command runs.',
  },
  {
    pkg: 'coding-tool-goal',
    dir: 'tool-goal',
    source: 'packages/goal/tool-goal/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.goals', 'ctx.systemPrompt', 'a calling Agent in an authorized open turn'],
    writes: ['tool/call', 'goal/change for mutations', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(GoalService)
      await ctx.plugin(ToolGoal)
    },
    note:
      'create, edit, pause, and resume require direct-human root authority; complete and blocked also accept the exact current goal round. The default blocked lower bound is three admitted rounds.',
  },
  {
    pkg: 'coding-tool-image-gen',
    dir: 'tool-image-gen',
    source: 'packages/image/tool-image-gen/src/index.ts',
    requires: ['ctx.tools', 'ctx.imageGeneration', 'a calling Agent session'],
    writes: ['tool/call', 'image-gen/created', 'durable image attachment', 'tool/result'],
    async mount(ctx) {
      // 目录采集显式模拟已配置服务；真正生成与会话归属不在此触发。
      ctx.provide('imageGeneration', { status: () => Promise.resolve({
        enabled: true, available: true, model: 'catalog',
      }), watchAvailability: () => () => {} } as never)
      await ctx.plugin(ToolImageGen)
    },
    note: 'The catalog simulates an available image service to collect these schemas. The Codex preset selects variant=codex and exposes only image_gen; other non-minimal presets expose generate_image, generate_images, canvas_state, and edit_image. Unavailable deployments register none of these tools, and execution still rechecks service availability.',
  },
  {
    pkg: 'coding-tool-ppt',
    dir: 'tool-ppt',
    source: 'packages/ppt/tool-ppt/src/index.ts',
    requires: ['ctx.tools', 'ctx.llm and ctx.attachments (AI review)',
      'ctx.imageGeneration and ctx.pptProjects (gallery attachment at execution time)', 'a calling Agent session'],
    writes: ['tool/call', 'project deck, history or copied media', 'rendered PNG or exported .pptx/PDF on request', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ToolPpt)
    },
    note:
      'The PPT preset installs this package\'s tools only in its Agent scope; other presets do not receive their schemas. '
      + 'The catalog mounts the LLM and attachment services to harvest the schema without executing project operations, '
      + 'model review, rendering, or attachment I/O. At execution time the Host supplies ctx.pptProjects; '
      + 'gallery attachment reads only this session\'s image IDs through ctx.imageGeneration and copies media without editing a page.',
  },
  {
    pkg: 'coding-tool-notes-tabs',
    dir: 'tool-notes-tabs',
    source: {
      notes_tabs: 'packages/notes/tool-notes-tabs/src/index.ts',
      notes_mindmap: 'packages/notes/tool-notes-tabs/src/mindmap-tool.ts',
      notes_flowchart: 'packages/notes/tool-notes-tabs/src/flowchart-tool.ts',
      notes_office: 'packages/notes/tool-notes-tabs/src/office-tool.ts',
    },
    requires: ['ctx.tools', 'ctx.webServer', 'ctx.connection', 'ctx.sessions', 'ctx.agents', 'ctx.fileLibrary', 'ctx.sandboxPolicy'],
    writes: ['tool/call', 'verified notes-tab snapshot and local HTTP publish route', 'versioned mind-map, flowchart and Office notes', 'managed Office exports', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      ctx.provide('fileLibrary', { notesRootPath: () => dshHomePath('notes') } as never)
      ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'read-only' }) } as never)
      ctx.provide('connection', { requestRejection: () => undefined } as never)
      ctx.provide('webServer', { host: '127.0.0.1', port: 0, register: () => () => {} } as never)
      await ctx.plugin(ToolNotesTabs)
    },
    note:
      'Only the notes preset registers these tools. The same-origin route verifies relative paths and the live notes Agent/session pair. Reading an active mind map or Office note requires an unambiguous published tab. Edits and Office exports require an explicit path and revision in a writable notes session.',
  },
  {
    pkg: 'coding-schedule',
    dir: 'schedule',
    source: 'packages/schedule/schedule/src/tools.ts',
    requires: ['ctx.tools', 'ctx.sessions', 'Session persistence', 'a future live root Agent'],
    writes: ['tool/call', 'schedule/change create or delete', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      const session = ctx.sessions.create(SessionId('tool-catalog-schedule'))
      const agent = { id: session.id, session } as Agent
      await mountCatalogChildScope(ctx, (childCtx) => {
        ToolSchedule.registerScheduleTools(ctx, childCtx, agent, () => {})
      }, agent, ['tools', 'systemPrompt'])
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'Registered only inside live root Agent scopes created after the opt-in Schedule plugin loads. '
      + 'Version 1 accepts after_seconds, explicit absolute at, and bounded fixed-rate every_seconds, '
      + 'and discloses session-local delivery; '
      + 'management reads and mutations require the shared Session persistence barrier.',
  },
  {
    pkg: 'coding-tool-context-compact',
    dir: 'tool-context-compact',
    source: 'packages/compaction/tool-context-compact/src/index.ts',
    requires: ['ctx.tools', 'ctx.compaction'],
    writes: ['tool/call', 'compaction/* transaction events for the replaced range', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(CatalogCompactionEngine)
      await ctx.plugin(ToolContextCompact)
    },
    note:
      'The tool only names what the remaining work must keep; range selection, the open-turn '
      + 'transaction, and the summary stay with the mounted backend. '
      + '`compactContext` compacts by span, so unrelated nodes appended while the summary runs '
      + 'survive the replacement.',
  },
  {
    pkg: 'coding-tool-lsp',
    dir: 'tool-lsp',
    source: 'packages/lsp/tool-lsp/src/index.ts',
    requires: ['ctx.tools', 'ctx.lsp', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tool registers from the seam alone; the schema does not depend on any provider.
      await ctx.plugin(Lsp)
      await ctx.plugin(ToolLsp)
    },
    note:
      'The lsp tool keeps provider selection and language-server subprocesses behind ctx.lsp, so its model-visible schema stays stable across providers. Requires a registered provider (e.g. `coding-lsp-stdio`) at runtime; without one, a query returns the structured `LSP_UNAVAILABLE` error rather than changing the schema.',
  },
  {
    pkg: 'coding-tool-ralph',
    dir: 'tool-ralph',
    source: 'packages/workflow/tool-ralph/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.subagents', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents every fresh round)'],
    writes: ['tool/call', 'tool/result', 'workflow and child session events during execution'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(VmWorkflowEngine, { provider: 'mock' })
      await ctx.plugin(ToolRalph, { subagentProvider: 'mock' })
    },
    note:
      'A fixed foreground workflow starts one fresh structured child per round; the model selects only the immutable objective and an optional round cap.',
  },
  {
    pkg: 'coding-tool-skill',
    dir: 'tool-skill',
    source: 'packages/skill/tool-skill/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.skills'],
    writes: ['tool/call', 'tool/result', 'user/message replacement catalogs via agent.inject()'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SkillRegistry)
      await ctx.plugin(SkillFileSystem, {
        dshHome: resolve(root, '.tmp/tool-catalog/.dsh'),
        agentsHome: resolve(root, '.tmp/tool-catalog/.agents'),
      })
      await ctx.plugin(ToolSkill)
    },
  },
  {
    pkg: 'coding-tool-session-control',
    dir: 'tool-session-control',
    source: 'packages/session/tool-session-control/src/index.ts',
    requires: ['ctx.tools', 'ctx.apiProxy', 'a calling Agent for cross-session delivery'],
    writes: ['tool/call', 'tool/result', 'the target session\'s log when a message is delivered'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      // 目录与宿主网关同一形状：这里只要列表/历史/投递三个入口可调用即可。
      ctx.provide('apiProxy', {
        sessions: {
          list: () => Promise.resolve({ rpcId: 'catalog', result: { ok: true, value: { items: [] } } }),
          history: () => Promise.resolve({
            rpcId: 'catalog',
            result: { ok: true, value: { events: [], hasMore: false } },
          }),
          prompt: () => Promise.resolve({ rpcId: 'catalog', result: { ok: true, value: { accepted: true } } }),
        },
      } as never)
      await ctx.plugin(ToolSessionControl)
    },
    note:
      'Cross-session coordination: the list and detail tools read the same gateway the client uses, and delivery '
      + 'resumes a cold session under the preset its log recorded, tagging the admitted message as relayed from '
      + 'the calling session.',
  },
  {
    pkg: 'coding-tool-session-query',
    dir: 'tool-session-query',
    source: 'packages/session-query/tool-session-query/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.sessionQuery', 'a calling Agent for workspace authority'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SqliteSessionQueryEngine, { path: ':memory:' })
      await ctx.plugin(ToolSessionQuery)
    },
    note:
      'The five read-only tools hide provider cursors and authorize every result from the immutable calling agent session. The package is opt-in; compositions that need enforced deadlines or bounded inline output also mount the generic timeout or spill policies.',
  },
  {
    pkg: 'coding-tool-subagent',
    dir: 'tool-subagent',
    source: 'packages/subagent/tool-subagent/src/index.ts',
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result', 'child session events through the chosen provider'],
    shippedNames: ['subagent', 'subagent_fork'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(ToolSubagent, { provider: 'mock' })
    },
    note:
      'The registered tool name is the load-time `toolName` config (default `subagent`); the schema above is that default. The shipped compositions load this package once per subagent backend, so the model additionally sees `subagent_fork` bound to the fork backend. Each instance\'s description, `run_in_background` parameter, and system-prompt policy follow its own `backgroundMode` and `enableRunInBackground`, so the two shipped schemas are not identical: `subagent` is `continuable` and defaults omitted calls to background with automatic settlement delivery, while `subagent_fork` stays `one-shot` and defaults them to foreground — see `packages/bundle/base/cordis.patch.yml` and `examples/acp-agent/cordis.yml`.',
  },
  {
    pkg: 'coding-tool-subagent-control',
    dir: 'tool-subagent-control',
    source: {
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      followup_task: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
      wait_agent: 'packages/subagent/tool-subagent-control/src/wait-agent.ts',
    },
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.agents and ctx.sessionProjections (list_agents only); a calling Agent inbox (wait_agent only)'],
    writes: ['tool/call', 'tool/result', 'child session events through ctx.subagents'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(ToolSubagentControl)
      await ctx.plugin(ToolSubagentListAgents)
      await ctx.plugin(ToolSubagentWaitAgent)
    },
    note:
      'The globally named control tools over continuable background subagents: provider-bound `tool-subagent` instances register distinct delegation tools, while this package registers `send_message` and `interrupt_agent` once, plus `list_agents` from its separately loaded `/list-agents` plugin (whose catalog rows use the sessionProjections and live Agent registries) and `wait_agent` from `/wait-agent`, which blocks on the inbox of the calling Agent instead of polling. The `wait_agent` schema above is rendered with its default budget; a deployment configures `defaultTimeoutMs`, `minTimeoutMs`, and `maxTimeoutMs`.',
  },
  {
    pkg: 'coding-tool-subagent-report',
    dir: 'tool-subagent-report',
    source: 'packages/subagent/tool-subagent-report/src/index.ts',
    requires: ['ctx.subagents', 'ctx.systemPrompt', 'a live continuable in-process child Agent'],
    writes: ['tool/call', 'tool/result', 'a user-role message in the direct parent session'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SubagentRuntime)
      const { reportDelivery } = ToolSubagentReport.Config({}) as { reportDelivery: SubagentReportDelivery }
      await mountCatalogChildScope(ctx, (childCtx) => {
        ToolSubagentReport.installReportTool(childCtx, ctx, reportDelivery)
      })
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'Registered per continuable in-process child rather than globally, so this schema is visible only '
      + 'inside such a child and survives its global `toolFilter`. The same contribution installs the '
      + 'child-scoped `tool:report` prompt section, which this catalog does not render. The parent-facing '
      + '`send_message` tool is installed independently.',
  },
  {
    pkg: 'coding-tool-jobs',
    dir: 'tool-jobs',
    source: 'packages/jobs/tool-jobs/src/index.ts',
    requires: ['ctx.tools', 'ctx.jobs', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result', 'user/message via agent.inject() for background completion notices'],
    async mount(ctx) {
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolTasks)
      // The `write_stdin` vocabulary is the second model-facing face of the same
      // registry; harvesting it here keeps one catalog row for the package.
      await ctx.plugin(ToolTasks, { vocabulary: 'write_stdin' })
    },
    note:
      'The kind-agnostic background-job controller: background bash commands, PTY sends, and subagents are read, listed, and killed through the same three tools. Loading the plugin attaches the controller that arms producers\' `ctx.jobs.start()`. The `vocabulary: write_stdin` config swaps that face for Codex\'s single session controller: it reads the output produced since the previous read, waits up to `yield_time_ms`, and interrupts with `\\u0003` (Ctrl-C); background commands have no stdin channel, so any other input is rejected.',
  },
  {
    pkg: 'coding-experimental-tool-agent-team',
    dir: 'tool-agent-team',
    source: 'packages/experimental/tool-agent-team/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.agentTeams', 'an exact live Team member Agent'],
    writes: ['tool/call', 'team/member', 'team/message/queued', 'team/message/delivered', 'team/task', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      const session = ctx.sessions.create(SessionId('tool-catalog-team-lead'))
      let agent!: Agent
      const membership = {
        get root() { return agent },
        id: session.id,
        role: 'lead' as const,
        name: 'lead',
      }
      ctx.provide('agentTeams', {
        tryMembership: (candidate: Agent) => candidate === agent ? membership : undefined,
        membership: () => membership,
      } as unknown as TeamService)
      await ctx.plugin(Object.assign((inner: Context) => {
        agent = {
          id: session.id,
          session,
          options: {},
          status: 'idle',
        } as unknown as Agent
        Object.assign(agent, { ctx: createScope(inner, agent).ctx })
        inner.agents.register(agent)
      }, { inject: ['tools', 'systemPrompt', 'agents', 'agentTeams'] }))
      await ctx.plugin(ToolTeam)
      catalogChildScopes.set(ctx, agent)
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'All ten tools are scoped to implicit Team Leads and durable teammates. The shipped dsh-base bundle keeps the package disabled; the documented Agent Teams profile patch enables it while disabling the legacy continuable-child control names.',
  },
  {
    pkg: 'coding-tool-todo',
    dir: 'tool-todo',
    source: 'packages/todo/tool-todo/src/index.ts',
    requires: ['ctx.tools', 'owning Agent session'],
    writes: ['tool/call', 'todo/write', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
    },
    note:
      'todo_write is session-owned state; UIs render the latest todo/write event as a checklist. `allowParallelInProgress` is required with no default, so the catalog states its choice: `true`, whose description invites several `in_progress` items. A deployment choosing `false` receives the same tool with a description asking for exactly one active task.',
  },
  {
    pkg: 'coding-tool-status',
    dir: 'tool-status',
    source: 'packages/session/tool-status/src/index.ts',
    requires: ['ctx.tools', 'owning Agent session with an open turn'],
    writes: ['tool/call', 'status/set', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolStatus)
    },
    note: 'set_status records a short current-turn progress report. null restores automatic progress; todo updates and turn boundaries clear the override. The optional turnStatus projection replays the latest same-turn report.',
  },
  {
    pkg: 'coding-tool-workflow',
    dir: 'tool-workflow',
    source: 'packages/workflow/tool-workflow/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents the script children)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tool injects `workflows`; boot the vm engine over a scripted
      // subagent provider to satisfy it. The schema does not depend on which
      // provider backs the engine.
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(VmWorkflowEngine, { provider: 'mock' })
      await ctx.plugin(ToolWorkflow)
    },
  },
  {
    pkg: 'coding-tool-web',
    dir: 'tool-web',
    source: 'packages/web/tool-web/src/index.ts',
    requires: ['ctx.tools', 'ctx.web', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Mount search and fetch providers so both tools register. Their schemas
      // do not depend on provider identity or availability.
      await ctx.plugin(WebRuntime)
      await ctx.plugin(WebSearchExa)
      await ctx.plugin(WebFetchLocal)
      await ctx.plugin(ToolWeb)
    },
    note:
      'web_search and web_fetch keep provider selection behind ctx.web so model-visible schemas stay stable across backend swaps.',
  },
]

/** One package's contribution to the catalog: its schemas plus attribution. */
interface CatalogPackage {
  pkg: string
  sources: Readonly<Record<string, string>>
  requires: string[]
  writes: string[]
  shippedNames?: string[]
  schemas: ToolSchema[]
  /** A deployment note (see {@link ToolPackage.note}), rendered after the tools. */
  note?: string
}

/** The whole catalog: one entry per booted tool package, in manifest order. */
export type ToolCatalog = CatalogPackage[]

/**
 * Assert the boot manifest covers every shipped tool package on disk (a
 * `tool-*` leaf under `packages/`).
 * Booting has no source declaration to enumerate, so this glob restores the
 * "a new tool cannot be silently undocumented" guarantee: an unlisted package
 * fails the generator (and the freshness gate) until it is added to
 * {@link TOOL_PACKAGES}. Exported for a direct negative test.
 * `scanRoot` defaults to the repo root; a test may point it at a fixture tree.
 */
export function assertManifestComplete(packages: ToolPackage[] = TOOL_PACKAGES, scanRoot: string = root): void {
  const onDisk = globSync('packages/*/tool-*', { cwd: scanRoot }).map(p => basename(p)).sort()
  const listed = new Set(packages.map(p => p.dir))
  const missing = onDisk.filter(dir => !listed.has(dir))
  if (missing.length > 0) {
    throw new Error(
      `gen-tool-catalog: ${missing.length} tool package(s) not in the boot manifest: ${missing.join(', ')}. `
      + 'Add each to TOOL_PACKAGES in scripts/gen-tool-catalog.ts so its schema is catalogued.',
    )
  }
}

/**
 * Assert one manifest entry actually registered a tool.
 * A tool package that boots without registering anything is a broken boot, not
 * an empty catalog section. The usual cause is an `inject` the entry's `mount`
 * does not satisfy: cordis leaves the plugin PENDING, every step here still
 * succeeds, and the generator writes a catalog missing that package's tools —
 * with the freshness gate green on it, because the omission is now what the
 * generator produces. {@link assertManifestComplete} cannot see this: the
 * package IS listed, it just contributed nothing.
 * @param entry - the manifest entry that was booted.
 * @param harvested - how many schemas its boot registered.
 * @throws when the boot registered no tool at all.
 */
export function assertToolsHarvested(entry: ToolPackage, harvested: number): void {
  if (harvested > 0) return
  throw new Error(
    `gen-tool-catalog: ${entry.pkg} booted without registering a single tool. `
    + 'Its plugin is most likely PENDING on a service this manifest entry does not mount — '
    + `compare the plugin's inject with mount() and requires: ${entry.requires.join(', ')}.`,
  )
}

/**
 * Boot each tool package on a fresh Context and harvest its model-facing
 * schemas. A fresh Context per package keeps attribution clean (each entry's
 * schemas come from exactly that package) and isolates a boot failure to its
 * own entry. Disposed after harvest so no executor/provider outlives the run.
 */
export async function collectToolCatalog(packages: ToolPackage[] = TOOL_PACKAGES): Promise<ToolCatalog> {
  assertManifestComplete(packages)
  const catalog: ToolCatalog = []
  for (const entry of packages) {
    const ctx = new Context()
    // Dispose in `finally` so a throw from `mount`/`schemas()` after earlier
    // plugins mounted still tears the context down (no leaked executor/provider
    // fiber) — the repo's "dispose must reach quiescence" rule.
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime, entry.toolsConfig ?? {})
      await entry.mount(ctx)
      const schemas = ctx.tools.schemas(entry.scope?.(ctx)).sort((a, b) => a.name.localeCompare(b.name))
      assertToolsHarvested(entry, schemas.length)
      catalog.push({
        pkg: entry.pkg,
        sources: Object.fromEntries(schemas.map(schema => [
          schema.name,
          toolSource(entry, schema.name),
        ])),
        requires: entry.requires,
        writes: entry.writes,
        schemas,
        ...entry.shippedNames !== undefined ? { shippedNames: entry.shippedNames } : {},
        ...entry.note !== undefined ? { note: entry.note } : {},
      })
    } finally {
      await ctx.fiber.dispose()
    }
  }
  return catalog
}

/** Resolve one harvested tool to the plugin source that registered it. */
function toolSource(entry: ToolPackage, toolName: string): string {
  if (typeof entry.source === 'string') return entry.source
  const source = entry.source[toolName]
  if (source === undefined) {
    throw new Error(
      `gen-tool-catalog: ${entry.pkg} has no source mapping for harvested tool ${toolName}`,
    )
  }
  return source
}

/** Render one tool's entry: name, description, JSON-Schema parameters, native input format, and source. */
function renderTool(schema: ToolSchema, source: string): string[] {
  const out = [`### \`${schema.name}\``, '']
  if (schema.description) out.push(schema.description, '')
  out.push('```json', JSON.stringify(schema.parameters, null, 2), '```', '')
  if (schema.inputFormat !== undefined) {
    out.push('Native input format:', '', '```lark', schema.inputFormat.definition, '```', '')
    if (schema.inputFormat.description !== undefined) out.push(`Native input description: ${schema.inputFormat.description}`, '')
  }
  out.push(`Source: [\`${source}\`](../${source})`, '')
  return out
}

function codeList(values: string[] | undefined): string {
  return values?.length ? values.map(value => `\`${value}\``).join(', ') : '-'
}

function tableCell(value: string | undefined): string {
  return value ? value.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '-'
}

/** Render the full catalog (pure, deterministic given the manifest-ordered input). */
export function render(catalog: ToolCatalog): string {
  const lines: string[] = [
    '<!-- Generated by scripts/gen-tool-catalog.ts — do not edit by hand.',
    '     Run `pnpm run gen-tool-catalog` to regenerate. -->',
    '',
    '# Tool Schema Catalog',
    '',
    'Every model-facing tool a shipped plugin contributes to `ctx.tools`: the `name`, `description`, JSON-Schema `parameters`, and optional native input format the model receives via the system-prompt assembly. It complements the [subsystem pages](subsystems/core.md) (the types plus each page\'s generated Cordis API region) — this page is the *tools* the agent is offered.',
    '',
    'This file is GENERATED and verified fresh by `pnpm run verify-tool-catalog` — do not edit it by hand. Unlike the cordis catalog (a pure source-AST pass), this generator BOOTS each tool plugin on a real context and reads `ctx.tools.schemas()`, because a tool schema is not statically knowable (runtime-spread enums, concatenated descriptions, config-driven names, raw-JSON-Schema MCP tools). A completeness guard globs `packages/*/tool-*` and fails if any package is missing from the generator\'s boot manifest, so a new tool cannot be silently undocumented. See the tool-schema-catalog design record.',
    '',
    'Scope: shipped product tools under `packages/*/tool-*`, each booted with its DEFAULT config, except where a Config field is REQUIRED with no default — there the generator must choose, and the per-package note records which branch this page shows. The registered tool NAME can be a load-time config (e.g. `tool-subagent`\'s `toolName`), so a deployment may expose a package under a different or additional name — a per-package note records those shipped aliases where they exist. The `examples/` demo tools (e.g. `echo`) are excluded, matching the cordis catalog\'s packages-only scope.',
    '',
    '## Tool Package Map',
    '',
    'This table connects model-visible tool names to the plugin package and service seams behind them. Exact JSON Schemas follow in the package sections below.',
    '',
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    ...catalog.map(entry => `| \`${entry.pkg}\` | ${codeList(entry.schemas.map(schema => schema.name))} | ${codeList(entry.requires)} | ${codeList(entry.writes)} | ${codeList(entry.shippedNames)} | ${tableCell(entry.note)} |`),
    '',
  ]
  for (const entry of catalog) {
    lines.push(`<a id="${githubSlug(entry.pkg)}"></a>`, '', `## \`${entry.pkg}\``, '')
    for (const schema of entry.schemas) {
      // Collection validated that every harvested schema has a source.
      const source = entry.sources[schema.name] as string
      lines.push(...renderTool(schema, source))
    }
    if (entry.note) lines.push(entry.note, '')
  }
  return lines.join('\n')
}

/** CLI entry: default writes the catalog, `--check` fails if the committed copy
 * is stale. Guarded behind an entry-point check so importing this module for
 * tests neither regenerates the committed file nor calls process.exit. */
async function main(): Promise<void> {
  const content = render(await collectToolCatalog())
  if (process.argv.includes('--check')) {
    let committed: string | null = null
    try {
      committed = readFileSync(resolve(root, OUT), 'utf8')
    } catch {
      // Only ENOENT (not yet generated) is expected; a present-but-unreadable
      // file is not a state this repo produces. Either way the remedy is the
      // same — regenerate — so treat a read failure as "stale".
      committed = null
    }
    if (committed === content) {
      console.log(`gen-tool-catalog: ${OUT} is up to date.`)
      process.exit(0)
    }
    console.error(`gen-tool-catalog: ${OUT} is stale. Run \`pnpm run gen-tool-catalog\` and commit ${OUT}.`)
    const committedLines = committed?.split('\n') ?? []
    const generatedLines = content.split('\n')
    const lineCount = Math.max(committedLines.length, generatedLines.length)
    for (let index = 0; index < lineCount; index += 1) {
      if (committedLines[index] === generatedLines[index]) continue
      console.error(`gen-tool-catalog: first difference at line ${index + 1}`)
      console.error(`  committed: ${JSON.stringify(committedLines[index])}`)
      console.error(`  generated: ${JSON.stringify(generatedLines[index])}`)
      break
    }
    process.exit(1)
  }

  writeFileSync(resolve(root, OUT), content)
  console.log(`gen-tool-catalog: wrote ${OUT}.`)
}

// Run only when invoked as a script, not when imported by a test.
if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  await main()
}
