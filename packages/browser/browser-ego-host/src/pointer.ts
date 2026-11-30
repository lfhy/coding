/**
 * 页面上的 Agent 指针开关。
 *
 * 指针由运行时画在页面 DOM 里，而且任何一次工具调用都可能重画它（默认组装下用的是
 * 常驻 `--serve` 进程），所以开关不能只存在某个进程的内存里：Host 把用户的选择写进
 * 运行时状态目录，每个渲染指针的进程都按同一个文件决定画不画；写完再让当前页面按新
 * 状态重画一次，用户点下去就能立刻看到结果。
 * @module coding-browser-ego-host/pointer
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { egoStateDirectory } from './session-space.ts'

const SENTINEL = '@@DSH_RESULT@@'

/** 状态目录里的指针开关文件名；`runtime/ego-linux/src/paths.mjs` 读的是同一个名字。 */
export const POINTER_STATE_FILE = 'agent-cursor.json'

function stateFile(): string {
  return join(egoStateDirectory(), POINTER_STATE_FILE)
}

/**
 * 读取当前的指针可见性。
 * @returns 文件缺失、不可读或内容不合法时按可见处理，因为开关默认是开的。
 */
export async function readPointerState(): Promise<boolean> {
  try {
    const raw: unknown = JSON.parse(await readFile(stateFile(), 'utf8'))
    return !(raw !== null && typeof raw === 'object' && 'visible' in raw && raw.visible === false)
  } catch { return true }
}

/**
 * 写入用户选择的指针可见性。
 * @param visible - 是否显示；`false` 让之后所有渲染出来的指针都不出现。
 * @returns 状态写入完成时返回；目录或文件不可写时抛出。
 */
export async function writePointerState(visible: boolean): Promise<void> {
  await mkdir(egoStateDirectory(), { recursive: true })
  await writeFile(stateFile(), JSON.stringify({ visible }), 'utf8')
}

/**
 * 生成一次「按新状态重画」脚本。
 *
 * 只重画当前活动页：切到别的标签会改变浏览器真正的前台页面，而这个开关不该顺带换页；
 * 其它页面上的残留指针会在它自己下一次被操作时按新状态消失。空间里还没有页面时
 * 返回 `ok: false`，由调用方决定这算不算成功。
 * @param space - 会话的任务空间名。
 * @returns 交给 `ego-browser nodejs` 的完整脚本。
 */
export function pointerScript(space: string): string {
  return `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n`
    + 'const __tabs = await browser.listTabs()\n'
    + 'const __active = __tabs.find(t => t.active) || __tabs[0]\n'
    + 'if (!__active) {\n'
    + `  console.log('${SENTINEL}' + JSON.stringify({ ok: false, reason: 'no page is open' }))\n`
    + '} else {\n'
    + '  await browser.switchTab(__active.targetId)\n'
    + '  await ego.setAgentCursorVisible()\n'
    + `  console.log('${SENTINEL}' + JSON.stringify({ ok: true }))\n`
    + '}\n'
}
