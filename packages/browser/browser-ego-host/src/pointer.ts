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

/** 运行时注入指针元素用的固定 id；隐藏规则只匹配它，不碰页面自己的元素。 */
export const POINTER_HOST_ID = 'ego-agent-cursor-overlay'

/** 本模块注入的隐藏规则 id；重复隐藏只更新同一条规则。 */
export const POINTER_STYLE_ID = 'dsh-agent-pointer-style'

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
 * 生成一次指针开关脚本。
 *
 * 两层机制一起用：页面里的隐藏规则立刻生效，既不依赖指针由哪个进程绘制，也不依赖
 * 运行时版本——正在跑的 `--serve` 常驻进程可能还是改动前的代码；状态文件则让之后启动的
 * 运行时进程在每次渲染、每次导航后自己跳过指针。规则只作用于运行时自己的指针元素。
 *
 * 只处理当前活动页：切到别的标签会改变浏览器真正的前台页面，而开关不该顺带换页；
 * 其它页面上的残留指针会在它自己下一次被操作时按状态文件消失。
 * @param space - 会话的任务空间名。
 * @param visible - 期望的可见性；false 表示隐藏。
 * @returns 交给 `ego-browser nodejs` 的完整脚本。
 */
export function pointerScript(space: string, visible: boolean): string {
  const apply = `await page.evaluate((hidden) => {
      const styleId = ${JSON.stringify(POINTER_STYLE_ID)}
      const hostId = ${JSON.stringify(POINTER_HOST_ID)}
      const style = document.getElementById(styleId)
      if (!hidden) {
        if (style) style.remove()
        return true
      }
      const rule = style ?? document.createElement('style')
      rule.id = styleId
      rule.textContent = '#' + hostId + ' { display: none !important }'
      if (!style) (document.head ?? document.documentElement).appendChild(rule)
      return true
    }, ${visible ? 0 : 1})
`
  return `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n`
    + 'const __tabs = await browser.listTabs()\n'
    + 'const __active = __tabs.find(t => t.active) || __tabs[0]\n'
    + 'if (!__active) {\n'
    + `  console.log('${SENTINEL}' + JSON.stringify({ ok: false, reason: 'no page is open' }))\n`
    + '} else {\n'
    + '  await browser.switchTab(__active.targetId)\n'
    + `  ${apply.replaceAll('\n', '\n  ').trimEnd()}\n`
    + '  // 新的运行时还能立刻按状态重画；旧进程没有这个方法，隐藏规则已经挡住了指针。\n'
    + '  if (typeof ego.setAgentCursorVisible === "function") await ego.setAgentCursorVisible()\n'
    + `  console.log('${SENTINEL}' + JSON.stringify({ ok: true }))\n`
    + '}\n'
}
