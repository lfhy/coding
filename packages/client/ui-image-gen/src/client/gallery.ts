/** 单会话画廊：旧读取可取消，新图提交后重新读取 Host 权威目录。 */
import { createSnapshotStore, type SnapshotStore } from 'coding-client-runtime/client'
import { generateImage, imageUrl, importReference, readGallery, readState, type GalleryItem, type ImageOutput, type ImageState } from './wire.ts'

/** 从两个固定素材索引提取的只读展示数据。 */
export interface InspirationCase {
  id: string
  sourceId: string
  sourceLabel: string
  title: string
  category: string
  prompt: string
  preview: string
  imageUrl: string
  width: number
  height: number
  sourceUrl?: string
}

/** 只保留图片元数据与读取状态，原始字节由浏览器访问同会话受限地址。 */
export interface GalleryViewState {
  phase: 'loading' | 'ready' | 'error'
  state: ImageState | null
  items: GalleryItem[]
  generating: boolean
  uploading: boolean
  lastResultId: string | null
  lastElapsedMs: number | null
  failed: boolean
}

/** 画廊的只读源、请求与画布放置动作。 */
export interface GalleryFace {
  readonly inspiration: readonly InspirationCase[]
  hooks: {
    gallery: SnapshotStore<GalleryViewState>
  }
  show: (shown: boolean) => void
  refresh: () => void
  generate: (prompt: string, imageId?: string | readonly string[], output?: ImageOutput) => Promise<boolean>
  importReference: (file: File) => Promise<GalleryItem | undefined>
  place: (imageId: string) => Promise<boolean>
  url: (id: string) => string
}

/** 每个 Session 独占一个目录控制器，隐藏与卸载均取消请求。 */
export class GalleryController {
  readonly view = createSnapshotStore<GalleryViewState>({ phase: 'loading', state: null, items: [], generating: false,
    uploading: false, lastResultId: null, lastElapsedMs: null, failed: false })
  private abort: AbortController | undefined
  private generation = 0
  private shown = false
  private disposed = false
  private poll: ReturnType<typeof setInterval> | undefined
  private inFlight: Promise<void> | undefined
  private requestedAttachmentId: string | undefined

  private active(): boolean { return this.shown && !this.disposed }
  private mounted(): boolean { return !this.disposed }

  /** @param sessionId - 图片所属的会话。 */
  constructor(readonly sessionId: string) {}

  /**
   * 从工具结果定位同会话图片；目录尚未读取时，在后续刷新成功后选中。
   * @param attachmentId - 工具结果已保存的附件标识，不接受外部图片地址。
   * @returns 无返回值；未知附件保持等待，不替换为其他图片。
   */
  openImage(attachmentId: string): void {
    if (this.disposed) return
    this.requestedAttachmentId = attachmentId
    this.selectRequestedImage()
  }

  private selectRequestedImage(): void {
    const item = this.view.getSnapshot().items.find(entry => entry.attachmentId === this.requestedAttachmentId)
    if (item === undefined) return
    this.requestedAttachmentId = undefined
    this.view.update((draft) => { draft.lastResultId = item.id; draft.lastElapsedMs = null })
  }

  /** 组件隐藏时取消请求；返回后重取，以包含其他入口产生的新图片。 */
  show(shown: boolean): void {
    if (this.shown === shown || this.disposed) return
    this.shown = shown
    if (shown) {
      void this.refresh()
      this.poll = setInterval(() => { if (this.inFlight === undefined) void this.refresh() }, 3_000)
    } else {
      this.abort?.abort()
      if (this.poll !== undefined) clearInterval(this.poll)
      this.poll = undefined
    }
  }

  /** 同时刷新状态与目录，已加载的图片在刷新期间继续显示。 */
  async refresh(): Promise<void> {
    if (this.disposed || !this.shown) return
    if (this.inFlight !== undefined) {
      this.abort?.abort()
      await this.inFlight
      if (this.abort?.signal.aborted && this.poll === undefined) return
    }
    this.abort?.abort()
    const controller = new AbortController()
    this.abort = controller
    const generation = ++this.generation
    // 后台轮询保持已有 ready 视图，避免空图库每三秒禁用输入并抢走焦点。
    if (this.view.getSnapshot().phase !== 'ready') this.view.update((draft) => { draft.phase = 'loading' })
    const reading = Promise.all([
      readState(this.sessionId, controller.signal), readGallery(this.sessionId, controller.signal),
    ])
    this.inFlight = reading.then(() => {}, () => {})
    try {
      const [state, gallery] = await reading
      if (controller.signal.aborted || generation !== this.generation) return
      this.view.update((draft) => { draft.phase = 'ready'; draft.state = state; draft.items = gallery.items })
      this.selectRequestedImage()
    } catch {
      if (generation !== this.generation || controller.signal.aborted) return
      this.view.update((draft) => { draft.phase = 'error' })
    } finally {
      if (generation === this.generation) this.inFlight = undefined
    }
  }

  /**
   * 保存新图后刷新，目录仍由 Host 的会话索引作准；失败不伪造本地图片项。
   * @param prompt - 非空用户描述。
   * @param imageId - 编辑时的同会话图片 id。
   * @returns 请求是否成功。
   */
  async generate(prompt: string, imageId?: string | readonly string[], output?: ImageOutput): Promise<boolean> {
    if (!this.shown || this.disposed || this.view.getSnapshot().generating || this.view.getSnapshot().uploading
      || this.view.getSnapshot().state?.available !== true || !prompt.trim()) return false
    const startedAt = Date.now()
    this.view.update((draft) => { draft.generating = true; draft.failed = false })
    try {
      const item = await generateImage(this.sessionId, prompt.trim(), imageId, output)
      if (!this.mounted()) return false
      this.view.update((draft) => {
        draft.lastResultId = item.id
        draft.lastElapsedMs = Math.max(0, Date.now() - startedAt)
      })
      // 页面在请求期间关闭时不发起刷新；重新显示会读取包含新图的权威目录。
      if (this.active()) await this.refresh()
      return true
    } catch {
      if (this.mounted()) this.view.update((draft) => { draft.failed = true })
      return false
    } finally {
      if (this.mounted()) this.view.update((draft) => { draft.generating = false })
    }
  }

  /**
   * 参考图先由 Host 附件服务准入并记入当前会话图库，再交给编辑操作引用。
   * @param file - 用户从本机选择的单张原始图。
   * @returns 持久图库项；失败或已卸载返回 undefined。
   */
  async importReference(file: File): Promise<GalleryItem | undefined> {
    if (!this.shown || this.disposed || this.view.getSnapshot().uploading || this.view.getSnapshot().generating) return undefined
    this.view.update((draft) => { draft.uploading = true; draft.failed = false })
    try {
      const item = await importReference(this.sessionId, file)
      if (!this.active()) return undefined
      await this.refresh()
      return item
    } catch {
      if (this.active()) this.view.update((draft) => { draft.failed = true })
      return undefined
    } finally {
      if (this.active()) this.view.update((draft) => { draft.uploading = false })
    }
  }

  /** 从 Host 图片路由取原字节的地址。 */
  url(id: string): string { return imageUrl(this.sessionId, id) }

  /** 卸载会话时释放请求，避免迟到的旧结果覆盖下一次挂载。 */
  dispose(): void {
    this.disposed = true
    this.abort?.abort()
    if (this.poll !== undefined) clearInterval(this.poll)
  }
}
