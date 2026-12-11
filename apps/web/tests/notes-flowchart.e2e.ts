/** 在真实 Web 组合中验收流程图编辑、助手写盘和活动标签发布。 */
import { CallId, LlmAdapter, type GenerateOptions, type StreamChunk } from 'coding-llm'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const PROVIDER = 'notes-flowchart-fixture'
const TOOL = 'notes_flowchart'
const READ = CallId('flowchart-read')
const EDIT = CallId('flowchart-edit')
const REPLY = 'I added a review decision to the current flowchart.'

interface FlowchartReadback {
  path: string
  revision: string
  items: { kind: 'node' | 'edge'; id: string; text: string }[]
}

/** 只替换外部模型：先从读取回执取目标和版本，再让笔记工具改写同一张流程图。 */
class FlowchartAdapter extends LlmAdapter {
  override listModels(provider: string) {
    return Promise.resolve([{ provider, id: 'editor', name: 'Test editor' }])
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    expect(options.tools?.some(tool => tool.name === TOOL)).toBe(true)
    const messages = options.messages.flatMap(message => message.content)
    const result = (id: typeof READ) => {
      const block = messages.find(item => item.type === 'tool-result' && item.toolCallId === id)
      if (block?.type !== 'tool-result') return undefined
      expect(block.isError).not.toBe(true)
      const text = block.content.find(item => item.type === 'text')
      if (text?.type !== 'text') throw new Error('流程图工具未返回文本回执')
      return JSON.parse(text.text) as FlowchartReadback
    }
    const read = result(READ)
    if (result(EDIT) !== undefined) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: REPLY } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const ship = read?.items.find(item => item.kind === 'node' && item.text === 'Ship')
    if (read !== undefined && ship === undefined) throw new Error('活动流程图未包含用户指定的节点')
    const id = read === undefined ? READ : EDIT
    const args = JSON.stringify(read === undefined ? { action: 'read' } : {
      action: 'edit',
      path: read.path,
      revision: read.revision,
      edits: [
        { op: 'update_node', id: ship!.id, text: 'Ship release' },
        { op: 'add_node', text: 'Review', shape: 'decision' },
      ],
    })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: TOOL, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: TOOL, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

it('新建流程图，浏览器与笔记助手共用同一张画布', async () => {
  const scaffold = await launchWebScaffold({ defaultModel: { provider: PROVIDER, model: 'editor' }, toolsMode: 'native' })
  try {
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], new FlowchartAdapter()), '笔记流程图测试模型')
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    const page = await newEnglishPage(browser)
    page.setDefaultTimeout(10_000)
    try {
      const log = watchConsole(page)
      await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      const directory = page.getByRole('complementary', { name: 'Note directory' })
      await directory.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New', exact: true }).click()
      await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: 'Flowchart' }).click()
      const create = page.getByRole('dialog', { name: 'New flowchart' })
      await create.getByLabel('Flowchart name').fill('Release flow')
      // 请求体由 Playwright 解析成 unknown，断言后读取以免对 any 直接取成员。
      const published = page.waitForResponse((response) => {
        if (!response.url().endsWith('/api/notes/tabs')) return false
        const body = response.request().postDataJSON() as { activeKind?: string } | null
        return body?.activeKind === 'flowchart'
      })
      await create.getByRole('button', { name: 'Create', exact: true }).click()
      const receipt = await published
      expect(receipt.status()).toBe(200)
      const { activeTabPath } = receipt.request().postDataJSON() as { sessionId: string; activeTabPath: string }
      expect(activeTabPath).toBe('Release flow.codingflowchart')
      expect(scaffold.ctx.tools.get(TOOL)).toBeUndefined()

      const canvas = page.getByRole('region', { name: 'Flowchart canvas' })
      const actions = page.getByRole('group', { name: 'Flowchart actions' })
      await page.getByText('The canvas has no nodes yet.', { exact: false }).waitFor()
      await actions.getByRole('button', { name: 'Add node', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Step', exact: true }).click()
      await page.getByRole('textbox', { name: 'Node text' }).fill('Build')
      await page.getByRole('textbox', { name: 'Node text' }).blur()
      await canvas.getByRole('button', { name: 'Build', exact: true }).waitFor()
      await expect.poll(async () =>
        (await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)).document.nodes[0]?.text).toBe('Build')

      await actions.getByRole('button', { name: 'Add node', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Step', exact: true }).click()
      await page.getByRole('textbox', { name: 'Node text' }).fill('Ship')
      await page.getByRole('textbox', { name: 'Node text' }).blur()
      await canvas.getByRole('button', { name: 'Ship', exact: true }).waitFor()

      await actions.getByRole('button', { name: 'Connect nodes', exact: true }).click()
      await canvas.getByRole('button', { name: 'Build', exact: true }).click()
      await canvas.getByRole('button', { name: 'Ship', exact: true }).click()
      await expect.poll(async () =>
        (await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)).document.edges.length).toBe(1)
      expect(await page.getByRole('button', { name: 'Export', exact: true }).count()).toBe(0)

      const input = page.locator('[data-page-assistant-track] textarea:visible').first()
      await input.fill('Add a review decision after shipping in the current flowchart.')
      await input.press('Enter')
      await page.getByText(REPLY, { exact: true }).waitFor({ timeout: 20_000 })
      await page.getByText('编辑流程图', { exact: true }).waitFor()
      await canvas.getByRole('button', { name: 'Ship release', exact: true }).waitFor()
      await canvas.getByRole('button', { name: 'Review', exact: true }).waitFor()
      const saved = await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)
      expect(saved.document.nodes.map((node: { text: string }) => node.text)).toEqual(['Build', 'Ship release', 'Review'])
      expect(saved.document.nodes[2]?.shape).toBe('decision')
      expect(saved.document.edges).toHaveLength(1)

      await page.getByRole('button', { name: 'Back to conversation', exact: true }).click()
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      await canvas.getByRole('button', { name: 'Review', exact: true }).waitFor()

      await page.setViewportSize({ width: 620, height: 800 })
      await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
      await directory.getByTitle('Release flow', { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
      const rename = page.getByRole('dialog', { name: 'Rename flowchart' })
      await rename.getByLabel('Flowchart name').fill('Release pipeline')
      await rename.getByRole('button', { name: 'Rename', exact: true }).click()
      await page.getByRole('tab', { name: 'Release pipeline', selected: true }).waitFor()
      expect((await scaffold.ctx.fileLibrary.readNoteFlowchart('Release pipeline.codingflowchart')).document.nodes)
        .toHaveLength(3)
      expect(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth)).toBe(true)

      await directory.getByTitle('Release pipeline', { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
      await page.getByRole('dialog', { name: 'Delete', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click()
      await directory.getByTitle('Release pipeline', { exact: true }).waitFor({ state: 'detached' })
      await expect(scaffold.ctx.fileLibrary.readNoteFlowchart('Release pipeline.codingflowchart'))
        .rejects.toThrow('笔记不存在')
      expect(log.pageErrors).toEqual([])
    } catch (error) {
      await saveFailureShot(page, 'notes-flowchart')
      throw error
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
