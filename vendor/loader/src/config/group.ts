import { Context, Service } from '@deepseek-ai/cordis'
import { isNullable } from '@deepseek-ai/cosmokit'
import { Entry, type EntryOptions } from './entry.ts'
import { EntryTree } from './tree.ts'
import { EntryValidationError, formatIssues, formatLocation, relocate, validateOptions, type Issue } from './utils.ts'

/** Runtime owner for a list of child loader entries. */
export class EntryGroup {
  static readonly key = Symbol.for('cordis.group')

  public data: EntryOptions[] = []

  constructor(public ctx: Context, public tree: EntryTree) {
    const entry = ctx.fiber.entry
    if (entry) entry.subgroup = this
  }

  get context(): Context {
    return this.ctx
  }

  /**
   * Create or replace the entry for `options`. Invalid options reject with `EntryValidationError` and dispose any entry already registered under their id.
   * @returns The full entry id.
   */
  async create(options: Omit<EntryOptions, 'id'>) {
    const issues = validateOptions(options, EntryTree.sep)
    if (issues.length) throw this._reject(options as EntryOptions, issues)
    const id = this.tree.ensureId(options)
    const existing = this.tree.store[id]
    const entry: Entry = existing ?? (this.tree.store[id] = new Entry(this.ctx.loader))
    const previousParent = entry.parent
    // Entry may be moved from another group,
    // so we need to update the parent reference.
    entry.parent = this
    // Use `create: true` to replace existing entry.options.
    try {
      await entry.update(options, true, true)
    } catch (error) {
      if (existing) {
        entry.parent = previousParent
      } else {
        delete this.tree.store[id]
      }
      throw error
    }
    return entry.id
  }

  /** 配置条目的源位置及其外层装配路径。 */
  getOuterStack(id: string): string[] {
    const location = this.tree.getLocation(id, [])
    const frames = location ? [`    at ${id} (${formatLocation(location)})`] : []
    return [...frames, ...this.ctx.fiber.entry?.getOuterStack() ?? []]
  }

  private _reject(options: EntryOptions, issues: Issue[]) {
    const error = new EntryValidationError(issues)
    const id = options?.id
    if (isNullable(id)) return error
    // unregistered first, so the disposal is not taken for a self-dispose
    const frames = this.getOuterStack(id)
    if (!frames.length) return error
    const locate = (path: PropertyKey[]) => this.tree.getLocation(id, path)
    relocate(error, formatIssues('invalid entry options', issues, locate), frames)
    return error
  }

  unlink(options: EntryOptions) {
    const config = this.data
    const index = config.indexOf(options)
    if (index >= 0) config.splice(index, 1)
  }

  async remove(id: string, isDispose = false) {
    const entry = this.tree.store[id]
    if (!entry || entry.parent !== this) return
    delete this.tree.store[id]
    await entry._dispose()
    if (!isDispose) {
      this.unlink(entry.options)
    }
    this.context.emit('loader/partial-dispose', entry, entry.options, false)
  }

  async update(config: EntryOptions[]) {
    const oldConfig = this.data as EntryOptions[]
    const seen = new Set<string>()
    for (const options of config) {
      const issues = validateOptions(options, EntryTree.sep)
      if (issues.length) throw this._reject(options, issues)
      const id = this.tree.ensureId(options)
      if (seen.has(id)) throw new TypeError(`duplicate loader entry id: ${id}`)
      seen.add(id)
    }
    const oldMap = Object.fromEntries(oldConfig.map(options => [options.id, options]))
    const newMap = Object.fromEntries(config.map(options => [options.id, options]))

    try {
      const outcomes = await Promise.allSettled(config.map(options => this.create(options)))
      // Disposal owns termination: sibling starts can still be settling after
      // the containing tree has gone away, but their failures no longer
      // describe a live update to roll back.
      if (this.ctx.fiber.uid === null) return
      const failures = outcomes
        .filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
        .map(outcome => outcome.reason)
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'loader entries failed to apply')
      await Promise.all(Object.keys(oldMap).filter(id => !newMap[id]).map(id => this.remove(id, true)))
      this.data = config
    } catch (error) {
      const removals = await Promise.allSettled(Object.keys(newMap)
        .filter(id => !oldMap[id]).map(id => this.remove(id, true)))
      const restorations = await Promise.allSettled(oldConfig.map(options => this.create(options)))
      const rollbackErrors = [...removals, ...restorations]
        .filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
        .map(outcome => outcome.reason)
      this.data = oldConfig
      if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], 'loader entry rollback failed')
      throw error
    }
  }

  async stop() {
    // 先同时发起释放，再等待全部依赖卸载，避免服务提供方等待尚未开始释放的依赖方。
    await Promise.all(this.data.map(options => this.remove(options.id, true)))
  }
}

/** Plugin that mounts a nested loader entry group. */
export class Group extends EntryGroup {
  static initial: Omit<EntryOptions, 'id'>[] = []
  static readonly [EntryGroup.key] = true

  constructor(public ctx: Context, public config: EntryOptions[]) {
    super(ctx, ctx.fiber.entry!.parent.tree)
    ctx.on('internal/update', config => this.update(config))
  }

  async* [Service.init]() {
    yield () => this.stop()
    await this.update(this.config)
  }
}
