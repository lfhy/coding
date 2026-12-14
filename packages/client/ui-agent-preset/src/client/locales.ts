/** Agent 预设设置行、新建会话入口、会话标签和管理分区共用的本地化文案。 */

/** 这些入口会读取的本地化键。 */
export type AgentPresetSettingsKey =
  | 'title' | 'description' | 'loading' | 'error' | 'userTrust' | 'seatHint' | 'headerHint'
  | 'nav' | 'sectionIntro' | 'builtIn' | 'setDefault' | 'view'
  | 'presetStandardName' | 'presetStandardDescription'
  | 'presetChatName' | 'presetChatDescription'
  | 'presetMinimalName' | 'presetMinimalDescription'
  | 'presetCordisName' | 'presetCordisDescription'
  | 'presetCodexName' | 'presetCodexDescription'
  | 'presetReverseName' | 'presetReverseDescription'
  | 'presetLongrunName' | 'presetLongrunDescription'
  | 'presetPptName' | 'presetPptDescription'
  | 'presetImageName' | 'presetImageDescription'
  | 'presetNotesName' | 'presetNotesDescription'
  | 'presetTerminalName' | 'presetTerminalDescription'
  | 'presetWebcloneName' | 'presetWebcloneDescription'
  | 'presetVideoName' | 'presetVideoDescription'
  | 'duplicate' | 'duplicateUnavailable' | 'delete' | 'presetId' | 'presetIdPlaceholder' | 'copyOf'
  | 'displayName' | 'displayNamePlaceholder'
  | 'inUse' | 'noDescription' | 'builtInGroup' | 'customGroup'
  | 'brokenBadge' | 'brokenNoCopy'
  | 'composition' | 'cancel' | 'close' | 'retry'
  | 'copyTitle' | 'copyIntro' | 'create' | 'creating' | 'creatorDraft'
  | 'openLocation' | 'showLocation' | 'revealedPathLabel'
  | 'idRequired' | 'idInvalid' | 'idTaken'
  | 'deleteTitle' | 'deleteDescription' | 'deleteConfirm' | 'deleting'

/** 英文文案。 */
export const en: Record<AgentPresetSettingsKey, string> = {
  title: 'Agent preset',
  description: 'Applies to sessions you start from now on. Running sessions keep the preset they began with.',
  loading: 'Loading presets…',
  error: 'Could not load agent presets.',
  userTrust: 'Custom',
  seatHint: 'Agent preset for the session you are about to start',
  headerHint: 'The agent preset this session runs, fixed when it started',
  nav: 'Agent presets',
  sectionIntro:
    'A preset is the plugin composition one session\'s agent runs — its tools, prompt, and capabilities. '
    + 'Duplicate an existing one and make it yours, or let the agent draft one for you in Creator mode.',
  builtIn: 'Built-in',
  setDefault: 'Set as default',
  view: 'View',
  presetStandardName: 'Standard mode',
  presetStandardDescription:
    'Full coding agent with file editing, shell, file and web search, skills, planning, goals, subagents, and workflows; tools are callable natively or through the Code Mode SDK so the model can combine multi-step operations in one TypeScript program.',
  presetChatName: 'Chat mode',
  presetChatDescription:
    'Q&A and discussion outside a project: the same tools as Standard mode, but the prompt asks for a web search '
    + 'of the latest information first instead of answering from memory or scanning your disk.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'Two-tool coding agent with persistent bash and str_replace_editor.',
  presetCordisName: 'Creator mode',
  presetCordisDescription:
    'Built for creating custom agent presets, with all Standard mode capabilities plus runtime inspection, plugin experiments, and preset-authoring guidance.',
  presetCodexName: 'Codex mode',
  presetCodexDescription:
    'Codex prompt and tool surface: shell, apply_patch, update_plan, web search, and continuable subagents with wait_agent, plus bundled skills for project setup, Go backend, frontend, and visual style.',
  presetReverseName: 'Reverse engineering mode',
  presetReverseDescription:
    'All Standard mode capabilities plus the REA engine as MCP tools and bundled reverse-engineering skills, for binaries, installers, firmware, and runtime behavior.',
  presetLongrunName: 'Long-run task mode',
  presetLongrunDescription:
    'Coordinates long tasks as phases: the main agent splits goals, runs subagents in parallel, waits for them, then has an independent review agent accept or reject the work; rejected goals go back to the same subagent, and handoffs keep only the main goal and acceptance state.',
  presetPptName: 'PPT creation mode',
  presetPptDescription:
    'Builds slide decks from the conversation: the agent creates and edits one project with ppt_* tools while the '
    + 'PPT workbench on the right shows and edits the same deck, then exports a .pptx; every revision stays undoable.',
  presetImageName: 'Image creation mode',
  presetImageDescription:
    'Create images one at a time or in batches, edit existing images, and view the results in the gallery and AI canvas on the right.',
  presetNotesName: 'Notes mode',
  presetNotesDescription:
    'Reads, writes, organizes, rewrites, and summarizes Markdown notes while preserving their structure and checking every change.',
  presetTerminalName: 'Terminal mode',
  presetTerminalDescription:
    'Built for terminal work: several persistent shells plus tools that list hosts and run one command on any of them, '
    + 'so the assistant drives local or remote terminals directly.',
  presetWebcloneName: 'Website cloning mode',
  presetWebcloneDescription:
    'All Standard mode capabilities plus bundled website-cloning skills: give it a URL and it rebuilds the real copy, '
    + 'fonts, assets, and interactions as a runnable local page; when a site needs a login you sign in yourself in the '
    + 'Agent browser panel on the right and cloning continues.',
  presetVideoName: 'Video mode',
  presetVideoDescription:
    'Creates and edits video with Remotion: links assets from the workspace or managed files, delivers the finished '
    + 'video to a chosen path, and writes motion design, captions, intros and outros, and asset compositing as editable '
    + 'project code checked frame by frame; a bundled skill carries the motion rules, and generated projects and videos '
    + 'stay out of workspace commits.',
  duplicate: 'Duplicate',
  duplicateUnavailable: 'This deployment has no writable preset directory',
  delete: 'Delete',
  presetId: 'Identifier',
  presetIdPlaceholder: 'my-agent',
  displayName: 'Name',
  displayNamePlaceholder: 'Shown in the picker; defaults to the identifier',
  inUse: 'In use',
  builtInGroup: 'Built-in',
  customGroup: 'Custom',
  noDescription: 'No description.',
  brokenBadge: 'Failed to load',
  brokenNoCopy: 'A preset that failed to load cannot be duplicated',
  copyOf: 'Copied from',
  composition: 'Composition (agent.cordis.yml)',
  cancel: 'Cancel',
  close: 'Close',
  retry: 'Retry',
  copyTitle: 'Duplicate preset',
  copyIntro:
    'The whole preset is copied on this machine. The identifier becomes its directory name and cannot '
    + 'be changed later; everything else is edited in the preset\'s own files.',
  create: 'Create',
  creating: 'Creating…',
  creatorDraft: 'Draft a custom preset with Creator mode',
  openLocation: 'Open folder',
  showLocation: 'Show location',
  revealedPathLabel: 'Preset files:',
  idRequired: 'Give the preset an identifier.',
  idInvalid: 'Use lowercase letters, digits, and hyphens, starting with a letter or digit.',
  idTaken: 'A preset with this identifier already exists.',
  deleteTitle: 'Delete this preset?',
  deleteDescription:
    'The preset directory is deleted. Sessions already running on it keep working; new sessions cannot select it.',
  deleteConfirm: 'Delete',
  deleting: 'Deleting…',
}

/** 简体中文文案。 */
export const zh: Record<AgentPresetSettingsKey, string> = {
  title: 'Agent 预设',
  description: '对此后新建的会话生效。运行中的会话保持它开始时的预设。',
  loading: '正在加载预设…',
  error: '无法加载 Agent 预设。',
  userTrust: '自定义',
  seatHint: '即将开始的这个会话所用的 Agent 预设',
  headerHint: '本会话运行的 Agent 预设，开始时即固定',
  nav: 'Agent 预设',
  sectionIntro: '预设即一个会话的 Agent 所运行的插件组装 —— 它的工具、提示词与能力。复制一份既有预设改成自己的，或用「创造模式」让 Agent 帮你创建。',
  builtIn: '内置',
  setDefault: '设为默认',
  view: '查看',
  presetStandardName: '标准模式',
  presetStandardDescription: '功能完整的编码 Agent，支持文件编辑、Shell、文件与网页检索、Skills、计划、目标、子代理和工作流；工具既可原生调用，也可通过 Code Mode SDK 用一个 TypeScript 程序组合多步操作。',
  presetChatName: '对话模式',
  presetChatDescription: '不在项目里工作时的问答与讨论：工具与标准模式相同，但提示词要求先用联网搜索获取最新信息再回答，不凭记忆猜易过期的内容。',
  presetMinimalName: '极简模式',
  presetMinimalDescription: '仅提供持久 bash 与 str_replace_editor 的双工具编码 Agent。',
  presetCordisName: '创造模式',
  presetCordisDescription: '用于创建自定义 Agent preset：具备标准模式的全部能力，并提供运行时检查、插件实验和 preset 创作指导。',
  presetCodexName: 'Codex 模式',
  presetCodexDescription: '对齐 Codex 的提示词与工具面：Shell、apply_patch、update_plan、联网搜索，以及带 wait_agent 的可继续子 agent；随包技能提供项目初始化、Go 后端、前端与视觉风格指引。',
  presetReverseName: '逆向分析模式',
  presetReverseDescription: '具备标准模式的全部能力，并接入 REA 逆向引擎的 MCP 工具与随模式分发的逆向调查技能，用于二进制、安装包、固件与运行时行为分析。',
  presetLongrunName: '长线任务模式',
  presetLongrunDescription: '把长任务按阶段推进：主 Agent 拆分目标、并行派发子 Agent、等待其结算，再由独立验收 Agent 判定通过与否；未通过打回原执行者继续修，上下文交接只保留主线目标与验收状态。',
  presetPptName: 'PPT 创作模式',
  presetPptDescription: '在对话里做 PPT：模型用 ppt_* 工具建工程、改页面与配色，右侧 PPT 工作台显示并手改同一份稿子，最后导出 .pptx；每一版都能撤销与回溯。',
  presetImageName: '画图模式',
  presetImageDescription: '在对话中单张或批量生成图片、编辑已有图片，并在右侧画廊和 AI 画布查看与整理创作结果。',
  presetNotesName: '笔记专用模式',
  presetNotesDescription: '专注于笔记的读写、整理、改写与归纳，保留 Markdown 结构并核对每次修改。',
  presetTerminalName: '终端模式',
  presetTerminalDescription: '面向终端工作台：提供多路持久 shell，以及列主机、在任意主机执行命令的工具，助手可以直接驱动本地或远端终端。',
  presetWebcloneName: '网页复刻模式',
  presetWebcloneDescription: '具备标准模式的全部能力，并随模式分发网页复刻技能：给定网址就复刻真实文案、字体、资产与交互，产出本地可运行、可编辑的页面；需要登录时在右侧 Agent 浏览器面板由你本人登录后继续。',
  presetVideoName: '视频模式',
  presetVideoDescription: '用 Remotion 创建和剪辑视频：关联工作区或文件管理中的素材，按指定路径交付成片；动效、字幕、片头片尾与素材合成都写成可编辑的工程代码，渲染后逐帧核对画面。随模式提供专业动效技能，视频工程与成片不进入工作区提交。',
  duplicate: '复制',
  duplicateUnavailable: '此部署未配置可写的预设目录',
  delete: '删除',
  presetId: '标识符',
  presetIdPlaceholder: 'my-agent',
  displayName: '名称',
  displayNamePlaceholder: '选择器中显示的名字，缺省用标识符',
  inUse: '当前使用',
  builtInGroup: '内置',
  customGroup: '自定义',
  noDescription: '暂无描述。',
  brokenBadge: '加载失败',
  brokenNoCopy: '预设加载失败，不能复制',
  copyOf: '复制自',
  composition: '组装（agent.cordis.yml）',
  cancel: '取消',
  close: '关闭',
  retry: '重试',
  copyTitle: '复制预设',
  copyIntro: '整个预设会在本机复制一份。标识符将成为目录名，事后无法更改；其余内容之后直接在预设自己的文件里编辑。',
  create: '创建',
  creating: '正在创建…',
  creatorDraft: '用「创造模式」创作自定义预设',
  openLocation: '打开目录',
  showLocation: '查看路径',
  revealedPathLabel: '预设文件：',
  idRequired: '请填写标识符。',
  idInvalid: '只能使用小写字母、数字与连字符，且以字母或数字开头。',
  idTaken: '该标识符已被占用。',
  deleteTitle: '删除该预设？',
  deleteDescription: '预设目录将被删除。已在其上运行的会话不受影响；新会话将无法再选择它。',
  deleteConfirm: '删除',
  deleting: '正在删除…',
}

/** 名单行中用于解析 Web 显示文案的字段。 */
export interface PresetDisplaySource {
  /** 不随语言变化的预设标识。 */
  readonly id: string
  /** 区分部署随包的预设与用户自定义预设。 */
  readonly trust: 'system' | 'user'
  /** 预设文件发布的原始名称。 */
  readonly name?: string
  /** 预设文件发布的原始说明。 */
  readonly description?: string
}

/** 按当前 Web 语言解析后的展示文案。 */
export interface PresetDisplayText {
  /** 本地化内置名称，或预设自身的名称／标识。 */
  readonly name: string
  /** 本地化内置说明，或预设自身的说明。 */
  readonly description?: string
}

interface PresetLocaleKeys {
  readonly name: AgentPresetSettingsKey
  readonly description: AgentPresetSettingsKey
}

const BUILT_IN_PRESET_KEYS: Readonly<Partial<Record<string, PresetLocaleKeys>>> = {
  standard: { name: 'presetStandardName', description: 'presetStandardDescription' },
  chat: { name: 'presetChatName', description: 'presetChatDescription' },
  minimal: { name: 'presetMinimalName', description: 'presetMinimalDescription' },
  cordis: { name: 'presetCordisName', description: 'presetCordisDescription' },
  codex: { name: 'presetCodexName', description: 'presetCodexDescription' },
  reverse: { name: 'presetReverseName', description: 'presetReverseDescription' },
  longrun: { name: 'presetLongrunName', description: 'presetLongrunDescription' },
  ppt: { name: 'presetPptName', description: 'presetPptDescription' },
  image: { name: 'presetImageName', description: 'presetImageDescription' },
  notes: { name: 'presetNotesName', description: 'presetNotesDescription' },
  terminal: { name: 'presetTerminalName', description: 'presetTerminalDescription' },
  webclone: { name: 'presetWebcloneName', description: 'presetWebcloneDescription' },
  video: { name: 'presetVideoName', description: 'presetVideoDescription' },
}

/**
 * 将随包系统预设的名称和说明映射为当前语言；用户自定义预设保留文件元数据。
 * @param preset - 待展示的名单行。
 * @param t - 当前 Web 语言的文案查询函数。
 * @returns 已知随包系统预设的本地化文案，或文件中的名称与说明。
 */
export function presetDisplayText(
  preset: PresetDisplaySource,
  t: (key: AgentPresetSettingsKey) => string,
): PresetDisplayText {
  const keys = preset.trust === 'system' ? BUILT_IN_PRESET_KEYS[preset.id] : undefined
  if (keys !== undefined) return { name: t(keys.name), description: t(keys.description) }
  return {
    name: preset.name ?? preset.id,
    ...preset.description === undefined ? {} : { description: preset.description },
  }
}

/**
 * 已有画图会话在服务关闭后仍保留身份；名单隐藏该模式时也要显示其本地化名称。
 * @param id - 会话当前或已暂存的模式标识。
 * @param options - Host 当前允许选择的模式名单。
 * @param t - 当前 Web 语言的文案查询函数。
 * @returns 已知模式的展示文案；名单未就绪或未知标识返回 undefined。
 */
export function currentPresetDisplayText(
  id: string,
  options: readonly PresetDisplaySource[],
  t: (key: AgentPresetSettingsKey) => string,
): PresetDisplayText | undefined {
  const option = options.find(entry => entry.id === id)
  if (option !== undefined) return presetDisplayText(option, t)
  if (id === 'image' && options.length > 0) return presetDisplayText({ id, trust: 'system' }, t)
  return undefined
}
