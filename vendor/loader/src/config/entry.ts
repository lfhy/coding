import { Context, Fiber, FiberState, Inject, ValidationError } from '@deepseek-ai/cordis'
import { deepEqual, isNullable, updateVolatile, volatileEntries, type Volatile } from '@deepseek-ai/cosmokit'
import { Loader } from '../index.ts'
import { EntryGroup } from './group.ts'
import { EntryTree, ModuleNotFoundError } from './tree.ts'
import { evaluate, formatIssues, formatLocation, isJsExpr, relocate } from './utils.ts'
import { equalExceptVolatile } from './diff.ts'

/** Serialized plugin entry options stored in loader config files. */
export interface EntryOptions {
  /** Stable id inside the containing entry tree. */
  id: string
  /** Module specifier imported by the entry tree. */
  name: string
  /** Config passed to the plugin. */
  config?: any
  /** Marks this entry as a nested group. */
  group?: boolean | null
  /** Prevents this entry and descendants from running. */
  disabled?: boolean | null
  /** Required services or service intercept config for this entry. */
  inject?: Inject | null
}

function updateError(stage: 'import' | 'dispose' | 'apply' | 'rollback', options: EntryOptions, cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return new Error(`failed to ${stage} loader entry ${options.id} (${options.name}): ${detail}`, { cause })
}

function takeEntries(object: {}, keys: string[]) {
  const result: [string, any][] = []
  for (const key of keys) {
    if (!(key in object)) continue
    result.push([key, object[key]])
    delete object[key]
  }
  return result
}

function sortKeys<T extends {}>(object: T, prepend = ['id', 'name'], append = ['config']): T {
  const part1 = takeEntries(object, prepend)
  const part2 = takeEntries(object, append)
  const rest = takeEntries(object, Object.keys(object)).sort(([a], [b]) => a.localeCompare(b))
  return Object.assign(object, Object.fromEntries([...part1, ...rest, ...part2]))
}

function replaceKeys<T extends {}>(target: T, source: T): T {
  for (const key of Object.keys(target)) Reflect.deleteProperty(target, key)
  return Object.assign(target, source)
}

/** One configured plugin node inside an `EntryTree`. */
export class Entry {
  static readonly key = Symbol.for('cordis.entry')

  public ctx: Context
  public fiber?: Fiber
  /** Raw import result before export normalization; HMR updates it after a successful reload. */
  public moduleNamespace: unknown
  public parent!: EntryGroup
  // safety: call `entry.update()` immediately after creating an entry
  public options = {} as EntryOptions
  public subgroup?: EntryGroup
  public subtree?: EntryTree

  _initTask?: Promise<void>
  _disposing = 0

  constructor(public loader: Loader) {
    this.ctx = loader.ctx.extend({ [Entry.key]: this })
    this.context.emit('loader/entry-init', this)
  }

  /**
   * Merge partial options into `target`; a nullish value deletes its key.
   * @param target - Options to modify in place.
   * @param options - Changes to apply.
   * @returns `target`.
   */
  static merge(target: Partial<EntryOptions>, options: Partial<EntryOptions>) {
    for (const [key, value] of Object.entries(options)) {
      if (isNullable(value)) {
        delete target[key]
      } else {
        target[key] = value
      }
    }
    return target
  }

  get context(): Context {
    return this.ctx
  }

  get id() {
    let id = this.options.id
    if (this.parent.tree.ctx.fiber.entry) {
      id = this.parent.tree.ctx.fiber.entry.id + EntryTree.sep + id
    }
    return id
  }

  /** True when this entry or any owning parent entry is disabled. */
  get disabled() {
    return this._disabled(this.options)
  }

  private _disabled(options: EntryOptions) {
    // group is always enabled
    if (options.group) return false
    if (this.disabledOf(options)) return true
    let entry = this.parent.ctx.fiber.entry
    while (entry) {
      if (this.disabledOf(entry.options)) return true
      entry = entry.parent.ctx.fiber.entry
    }
    return false
  }

  /**
   * Effective disabled state: a `!!js` expression evaluates against the loader
   * context. The raw node stays in the options, so write-back keeps the form.
   */
  private disabledOf(options: EntryOptions): boolean {
    return isJsExpr(options.disabled)
      ? Boolean(this.evaluate(options.disabled.__jsExpr))
      : Boolean(options.disabled)
  }

  evaluate(expr: string) {
    return evaluate(this.ctx, expr)
  }

  private async _patchContext(diff: string[]) {
    await this.context.waterfall('loader/patch-context', this, async () => {
      Object.setPrototypeOf(this.ctx, this.parent.ctx)

      if (this.fiber?.uid && (diff.includes('config') || this.options.group)) {
        // A simultaneous context/config edit must restart against the new dependencies.
        const fiber = this.fiber.ctx.fiber
        for (const name of Object.keys(fiber.inject)) fiber._checkImpl(name)
        await fiber.update(this.options.config, true)
      }
    })
  }

  async refresh() {
    if (this.fiber) return
    if (this.disabled) return
    await this.init()
  }

  async _dispose(fiber = this.fiber) {
    if (!fiber) return
    if (this.fiber === fiber) this.fiber = undefined
    this._disposing += 1
    try {
      await fiber.dispose()
    } finally {
      this._disposing -= 1
    }
  }

  /** Merge new options, restart as needed, and persist through the parent tree. */
  async update(options: Partial<EntryOptions>, create = false, force = false) {
    const previousOptions = this.options
    const legacy = { ...previousOptions }
    const candidate = create ? options as EntryOptions : { ...previousOptions }
    if (!create) {
      for (const [key, value] of Object.entries(options)) {
        if (isNullable(value)) {
          delete candidate[key as keyof EntryOptions]
        } else {
          candidate[key as keyof EntryOptions] = value as never
        }
      }
    }
    sortKeys(candidate)

    const diff = Object
      .keys({ ...candidate, ...legacy })
      .filter(key => !deepEqual(candidate[key as keyof EntryOptions], legacy[key as keyof EntryOptions], key === 'config'))
    if (!diff.length && !force) return

    const commit = () => {
      if (create) return
      this.options = replaceKeys(previousOptions, candidate)
    }

    const previous = this.fiber
    if (diff.length === 1 && diff[0] === 'config' && previous?.state === FiberState.ACTIVE
      && Object.getPrototypeOf(this.ctx) === this.parent.ctx
      && equalExceptVolatile(legacy.config, candidate.config, previous.runtime?.Config)) {
      this.options = candidate
      previous.rawConfig = candidate.config
      if (this._commitVolatile()) {
        commit()
        return
      }
    }
    if (!previous?.uid) {
      this.fiber = undefined
      this.options = candidate
      try {
        if (!this._disabled(candidate)) await this.init()
      } catch (error) {
        this.options = previousOptions
        throw error
      }
      commit()
      return
    }

    if (this._disabled(candidate)) {
      this.options = candidate
      try {
        await this._dispose(previous)
      } catch (error) {
        this.options = previousOptions
        throw updateError('dispose', candidate, error)
      }
      commit()
      this.context.emit('loader/partial-dispose', this, legacy, true)
      return
    }

    const replace = diff.some(key => key === 'name' || key === 'inject' || key === 'group')
    if (!replace) {
      this.options = candidate
      try {
        await this._patchContext(diff)
      } catch (error) {
        this.options = previousOptions
        try {
          await this._patchContext(diff)
        } catch (rollbackError) {
          throw updateError('rollback', legacy, new AggregateError([error, rollbackError]))
        }
        this.context.emit('loader/partial-dispose', this, candidate, true)
        throw updateError('apply', candidate, error)
      }
      commit()
      this.context.emit('loader/partial-dispose', this, legacy, true)
      return
    }

    const previousModule = this.moduleNamespace
    let candidateModule = previousModule
    let plugin: any
    try {
      plugin = diff.includes('name')
        ? this.loader.unwrapExports(candidateModule = await this.parent.tree.import(candidate.name, this.getOuterStack))
        : previous.runtime!.callback
    } catch (error) {
      throw updateError('import', candidate, error)
    }

    const previousPlugin = previous.runtime!.callback
    this.options = candidate
    try {
      await this._dispose(previous)
    } catch (error) {
      this.options = previousOptions
      throw updateError('dispose', candidate, error)
    }

    try {
      await this._start(plugin)
      this.moduleNamespace = candidateModule
    } catch (error) {
      this.options = previousOptions
      try {
        await this._start(previousPlugin)
      } catch (rollbackError) {
        throw updateError('rollback', legacy, new AggregateError([error, rollbackError]))
      }
      this.context.emit('loader/partial-dispose', this, candidate, true)
      throw updateError('apply', candidate, error)
    }
    commit()
    this.context.emit('loader/partial-dispose', this, legacy, true)
  }

  /**
   * Parse a volatile-only raw config change and commit its values into the running fiber's references.
   * An invalid candidate is logged and leaves the running references unchanged; the raw config stays retained for the next activation.
   * @returns `false` when an ordinary effective value changed, so the caller applies the ordinary update lifecycle.
   */
  private _commitVolatile(): boolean {
    const fiber = this.fiber!.ctx.fiber
    const refs = volatileEntries(fiber.effectiveConfig)
    if (!refs.length) return true
    const raw = this.options.config
    let candidate: unknown
    try {
      candidate = fiber.resolveConfig(raw)
    } catch (error) {
      this.ctx.logger.warn('volatile config update failed for %C', this.options.id)
      this.ctx.logger.warn(error)
      return true
    }
    if (!deepEqual(fiber.effectiveConfig, candidate, true)) {
      this.ctx.logger.debug('ordinary config values of %C changed with its volatile values; applying the ordinary update', this.options.id)
      return false
    }
    const paths = refs.flatMap(({ path, ref }) => {
      const source = path.reduce<unknown>((value, key) => Reflect.get(value as object, key), candidate) as Volatile<unknown>
      if (deepEqual(ref.get(), source.get(), true)) return []
      updateVolatile(ref, source)
      return [path]
    })
    if (!paths.length) return true
    const self: Context = Object.create(fiber.ctx)
    self[Context.filter] = (owner: Context) => owner.fiber === fiber
    try {
      fiber.ctx.emit(self, 'loader/volatile-update', paths)
    } catch (error) {
      // A listener failure must not fail the entry update; every value is already committed.
      this.ctx.logger.warn(error)
    }
    return true
  }

  /**
   * Where a value of this entry's options is written.
   * @param path - Path inside the entry options; empty for the entry itself.
   * @returns The source position, or undefined when the tree has no source.
   */
  getLocation(path: PropertyKey[] = []) {
    return this.parent.tree.getLocation(this.options.id, path)
  }

  /** Stack frames from this entry out through its owning entries, each with its source position when known. */
  getOuterStack = () => this.parent.getOuterStack(this.options.id)

  /**
   * Rewrite a config validation error to list each issue with its source position, when this entry has a source.
   * @param error - Error to rewrite in place.
   */
  traceValidation(error: ValidationError) {
    const frames = this.getOuterStack()
    // an entry outside any source has nothing to point to
    if (!frames.length) return
    const issues = error.issues.map(({ message, path }) => ({ message, path: ValidationError.normalizePath(path) }))
    const locate = (path: PropertyKey[]) => this.getLocation(['config', ...path])
    relocate(error, formatIssues('invalid config', issues, locate), frames)
  }

  private _reportImport(error: unknown) {
    if (error instanceof ModuleNotFoundError) {
      const location = this.getLocation(['name'])
      if (location) {
        // before Node's hints
        const [first, ...hints] = error.message.split('\n')
        relocate(error, [`${first} (at name, ${formatLocation(location)})`, ...hints].join('\n'), this.getOuterStack())
      }
    }
    this.ctx.logger.error(error)
  }

  /** Import and start the configured plugin if it is not already running. */
  async init() {
    try {
      await (this._initTask ??= this._init())
    } finally {
      this._initTask = undefined
      if (!this.loader.getTasks().length) this.ctx.reflect.notify(['loader'])
    }
    await this._await()
  }

  async _await() {
    try {
      await this.fiber?.await()
    } catch (error) {
      throw updateError('apply', this.options, error)
    }
  }

  private async _init() {
    let plugin: any
    try {
      this.moduleNamespace = await this.parent.tree.import(this.options.name, this.getOuterStack)
      plugin = this.loader.unwrapExports(this.moduleNamespace)
    } catch (error) {
      this._reportImport(error)
      throw updateError('import', this.options, error)
    }
    try {
      await this._start(plugin)
    } catch (error) {
      throw updateError('apply', this.options, error)
    }
  }

  private async _start(plugin: any) {
    let fiber: Fiber | undefined
    try {
      await this._patchContext([])
      this.loader.showLog(this, 'apply')
      fiber = this.fiber = this.ctx.registry.plugin(plugin, this.options.config, this.getOuterStack)
      await fiber.await()
    } catch (error) {
      await this._dispose(fiber)
      throw error
    }
  }
}
