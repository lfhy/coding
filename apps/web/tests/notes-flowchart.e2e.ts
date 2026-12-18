/** 在真实 Web 组合中验收流程图创建、draw.io iframe 加载、助手写盘和活动标签发布。 */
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
const DRAWIO_ORIGIN = 'https://embed.diagrams.net'
const DRAWIO_PAGE = `<!doctype html><html><body><script>
  let loaded = false
  const init = () => parent.postMessage(JSON.stringify({ event: 'init' }), '*')
  window.addEventListener('message', (event) => {
    let message
    try { message = JSON.parse(event.data) } catch { return }
    if (message.action !== 'load') return
    loaded = true
    window.__loadedXml = message.xml
    document.body.dataset.loadCount = String(Number(document.body.dataset.loadCount ?? '0') + 1)
    document.body.dataset.hasSeed = message.xml.includes('value="Build"') && message.xml.includes('value="Ship"') ? 'true' : 'false'
  })
  init()
  const timer = setInterval(() => { if (!loaded) init() }, 200)
  window.__sendAutosave = (xml) => parent.postMessage(JSON.stringify({ event: 'autosave', xml }), '*')
</script></body></html>`

interface FlowchartReadback {
  path: string
  revision: string
  items: { kind: 'node' | 'edge'; id: string; text: string }[]
}

/** 只替换外部模型：从读取回执取目标和版本，再让笔记工具改写同一张 draw.io 流程图。 */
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
    const target = read?.items.find(item => item.kind === 'node' && item.text === 'Browser save')
      ?? read?.items.find(item => item.kind === 'node')
    if (read !== undefined && target === undefined) throw new Error('活动 draw.io 流程图未包含可编辑节点')
    const id = read === undefined ? READ : EDIT
    const args = JSON.stringify(read === undefined ? { action: 'read' } : {
      action: 'edit',
      path: read.path,
      revision: read.revision,
      edits: [
        { op: 'update_node', id: target!.id, text: 'Ship release' },
        { op: 'add_node', text: 'Review', shape: 'decision' },
      ],
    })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name: TOOL, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: TOOL, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

it('新建流程图，浏览器与笔记助手共用同一张 draw.io 画布', async () => {
  const scaffold = await launchWebScaffold({ defaultModel: { provider: PROVIDER, model: 'editor' }, toolsMode: 'native' })
  try {
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], new FlowchartAdapter()), '笔记流程图测试模型')
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    const page = await newEnglishPage(browser)
    page.setDefaultTimeout(10_000)
    try {
      await page.route(`${DRAWIO_ORIGIN}/**`, route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: DRAWIO_PAGE,
      }))
      const log = watchConsole(page)
      await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      const directory = page.getByRole('complementary', { name: 'Note directory' })
      await directory.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New', exact: true }).click()
      await page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: 'Flowchart' }).click()
      const create = page.getByRole('dialog', { name: 'New flowchart' })
      await create.getByLabel('Flowchart name').fill('Release flow')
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

      const iframe = page.getByTitle('draw.io flowchart editor')
      await iframe.waitFor({ state: 'visible' })
      expect(await iframe.getAttribute('src')).toMatch(/https:\/\/embed\.diagrams\.net\//u)
      await expect.poll(() => page.frames().some(frame => frame.url().startsWith(`${DRAWIO_ORIGIN}/`))).toBe(true)
      const drawioFrame = page.frames().find(frame => frame.url().startsWith(`${DRAWIO_ORIGIN}/`))
      if (drawioFrame === undefined) throw new Error('draw.io 测试页面未加载')
      const loadedXml = () => drawioFrame.evaluate(() => (
        (window as unknown as { __loadedXml?: unknown }).__loadedXml
      ))
      const initial = await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)
      await expect.poll(loadedXml).toBe(initial.document)
      const seeded = await scaffold.ctx.fileLibrary.editNoteFlowchart(activeTabPath, initial.revision, [
        { op: 'add_node', id: 'build', text: 'Build', shape: 'process' },
        { op: 'add_node', id: 'ship', text: 'Ship', shape: 'terminator' },
        { op: 'add_edge', id: 'build-ship', from: 'build', to: 'ship' },
      ])
      expect(seeded.graph.nodes.map(node => node.text)).toEqual(['Build', 'Ship'])
      await expect.poll(async () => (await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)).graph.nodes).toHaveLength(2)
      await page.getByRole('button', { name: 'Reload flowchart', exact: true }).click()
      await expect.poll(loadedXml).toBe(seeded.document)

      const browserXml = seeded.document.replace('value="Ship"', 'value="Browser save"')
      expect(browserXml).not.toBe(seeded.document)
      await drawioFrame.evaluate((xml) => {
        const sendAutosave = (window as unknown as { __sendAutosave?: (value: string) => void }).__sendAutosave
        if (sendAutosave === undefined) throw new Error('draw.io 测试页面未提供自动保存入口')
        sendAutosave(xml)
      }, browserXml)
      await expect.poll(async () => (await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)).graph.nodes
        .map(node => node.text)).toContain('Browser save')

      const input = page.locator('[data-page-assistant-track] textarea:visible').first()
      await input.fill('Add a review decision after shipping in the current flowchart.')
      await input.press('Enter')
      await page.getByText(REPLY, { exact: true }).waitFor({ timeout: 20_000 })
      const saved = await scaffold.ctx.fileLibrary.readNoteFlowchart(activeTabPath)
      expect(saved.graph.nodes.map(node => node.text)).toEqual(['Build', 'Ship release', 'Review'])
      expect(saved.graph.nodes[2]?.shape).toBe('decision')
      expect(saved.graph.edges).toHaveLength(1)

      await page.getByRole('button', { name: 'Back to conversation', exact: true }).click()
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      await page.getByTitle('draw.io flowchart editor').waitFor({ state: 'visible' })

      await page.setViewportSize({ width: 620, height: 800 })
      await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
      await directory.getByTitle('Release flow', { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
      const rename = page.getByRole('dialog', { name: 'Rename flowchart' })
      await rename.getByLabel('Flowchart name').fill('Release pipeline')
      await rename.getByRole('button', { name: 'Rename', exact: true }).click()
      await page.getByRole('tab', { name: 'Release pipeline', selected: true }).waitFor()
      expect((await scaffold.ctx.fileLibrary.readNoteFlowchart('Release pipeline.codingflowchart')).graph.nodes).toHaveLength(3)
      expect(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth)).toBe(true)

      await directory.getByTitle('Release pipeline', { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
      await page.getByRole('dialog', { name: 'Delete', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click()
      await directory.getByTitle('Release pipeline', { exact: true }).waitFor({ state: 'detached' })
      await expect(scaffold.ctx.fileLibrary.readNoteFlowchart('Release pipeline.codingflowchart')).rejects.toThrow('笔记不存在')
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
