/** 终端入口与页面文案键。 */
export const NS = 'terminal'

export type TerminalLocaleKey =
  | 'nav' | 'title' | 'hosts' | 'newConnection' | 'localHost' | 'empty'
  | 'welcomeHeadline' | 'welcomeDescription' | 'localHint' | 'hostHint' | 'hostPending' | 'hostNotReady'
  | 'connect' | 'connecting' | 'connectError' | 'presetError' | 'entryError'
  | 'newTerminal' | 'splitRight' | 'splitDown' | 'closeTerminal' | 'dragHint'
  | 'assistant' | 'terminalLabel' | 'terminalStatusConnecting' | 'terminalStatusConnected'
  | 'terminalStatusDisconnected' | 'terminalStatusExited' | 'terminalStatusError' | 'terminalProtocolError'
  | 'reconnect' | 'noTerminal' | 'closePage'

/** 简体中文文案。 */
export const zh: Record<TerminalLocaleKey, string> = {
  nav: '终端', title: '终端', hosts: '主机列表', newConnection: '新连接', localHost: '本地终端',
  empty: '还没有主机。用「新连接」连接一台 SSH 主机。',
  welcomeHeadline: '连接一台主机开始',
  welcomeDescription: '从左侧选择主机，或用「新连接」连接一台 SSH 主机。中间是可拖拽分屏的终端，右侧助手默认使用终端模式。',
  localHint: '在本机默认目录打开终端', hostHint: '在 {path} 中打开终端',
  hostPending: '还没有选择远端目录', hostNotReady: '这台主机还没有选择远端目录，先点「新连接」连接一次并选定目录。',
  connect: '连接', connecting: '正在连接…', connectError: '无法连接这台主机，请重试。',
  presetError: '终端模式暂不可用，已按当前模式连接。',
  entryError: '无法打开终端页面，请重试。',
  newTerminal: '新建终端', splitRight: '向右分屏', splitDown: '向下分屏',
  closeTerminal: '关闭{title}', dragHint: '拖动调整终端大小',
  assistant: 'AI 助手', terminalLabel: '终端',
  terminalStatusConnecting: '正在连接…', terminalStatusConnected: '已连接',
  terminalStatusDisconnected: '连接已断开', terminalStatusExited: '终端已退出（{code}）',
  terminalStatusError: '终端错误：{message}', terminalProtocolError: '终端返回了无法识别的数据。',
  reconnect: '重新连接', noTerminal: '这个主机还没有终端，先新建一个。', closePage: '返回对话',
}

/** 英文文案。 */
export const en: Record<TerminalLocaleKey, string> = {
  nav: 'Terminal', title: 'Terminal', hosts: 'Hosts', newConnection: 'New connection', localHost: 'Local terminal',
  empty: 'No hosts yet. Use New connection to add an SSH host.',
  welcomeHeadline: 'Connect a host to start',
  welcomeDescription: 'Pick a host on the left, or use New connection to add an SSH host. The middle holds draggable split terminals; the assistant on the right runs in terminal mode by default.',
  localHint: 'Open a terminal in the local default directory', hostHint: 'Open a terminal in {path}',
  hostPending: 'No remote directory chosen yet', hostNotReady: 'This host has no remote directory yet. Connect it once from New connection and pick a directory.',
  connect: 'Connect', connecting: 'Connecting…', connectError: 'Could not connect to this host. Try again.',
  presetError: 'Terminal mode is unavailable; connected with the current mode.',
  entryError: 'Could not open the terminal page. Try again.',
  newTerminal: 'New terminal', splitRight: 'Split right', splitDown: 'Split down',
  closeTerminal: 'Close {title}', dragHint: 'Drag to resize terminals',
  assistant: 'AI assistant', terminalLabel: 'Terminal',
  terminalStatusConnecting: 'Connecting…', terminalStatusConnected: 'Connected',
  terminalStatusDisconnected: 'Connection lost', terminalStatusExited: 'Terminal exited ({code})',
  terminalStatusError: 'Terminal error: {message}', terminalProtocolError: 'The terminal sent an unrecognized message.',
  reconnect: 'Reconnect', noTerminal: 'This host has no terminal yet. Create one first.', closePage: 'Back to conversation',
}
