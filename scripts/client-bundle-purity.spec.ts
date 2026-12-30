/**
 * 固定 clientBundle 的单 factory 输出、模块请求限制与虚拟 CSS 的物理文件监听。
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'tsdown'
import { describe, expect, it, vi } from 'vitest'
import { clientBundle, requestedExternals } from '../packages/client/tsdown.client.ts'

type ResolveId = (source: string) => null | { id: string; external: boolean }

interface CssModulePlugin {
  name: string
  resolveId?: (source: string, importer: string | undefined) => null | string
  load?: (this: { addWatchFile: (id: string) => void }, id: string) => Promise<unknown>
}

/** A representative dynamic bundle using the shared client baseline. */
const REQUESTING_PACKAGE = 'coding-client-ui-conversation'

function clientConfigs(id = REQUESTING_PACKAGE) {
  return clientBundle(id, ['lib/types/index.js', 'lib/types/invariant.js'])(
    { env: { DSH_BUILD_FACE: 'client' } },
  ).filter(config => config.platform === 'browser')
}

describe('client bundle build faces', () => {
  it('watches source in development and consumes emitted JavaScript in the Client build', () => {
    const bundle = clientBundle('coding-client-test', ['lib/types/index.js'])
    const development = bundle({ env: {} }).find(config => config.platform === 'browser')
    const artifact = bundle({ env: { DSH_BUILD_FACE: 'client' } })
      .find(config => config.platform === 'browser')

    expect(development?.entry).toEqual({ client: 'src/client/index.ts' })
    expect(artifact?.entry).toEqual({ client: 'lib/types/client/index.js' })
  })
})

function clientSourceMapPath(packagePath: string): string {
  return fileURLToPath(new URL(`../packages/${packagePath}/lib/client.js.map`, import.meta.url))
}

function purityResolveId(id = REQUESTING_PACKAGE): ResolveId {
  // libEntry is spelled at every call site (no default) so the
  // package-invariants text check can see the invariant entry per package.
  const configs = clientConfigs(id)
  const plugins = (configs[0] as { plugins: { name: string; resolveId?: unknown }[] }).plugins
  const gate = plugins.find(p => p.name === 'dsh-client-bundle-purity')
  if (gate?.resolveId === undefined) throw new Error('purity plugin missing from client config')
  return gate.resolveId as ResolveId
}

function cssModulePlugin(): CssModulePlugin {
  const configs = clientConfigs()
  const plugins = (configs[0] as { plugins: CssModulePlugin[] }).plugins
  const plugin = plugins.find(candidate => candidate.name === 'dsh-css-modules-inline')
  if (plugin?.resolveId === undefined || plugin.load === undefined) {
    throw new Error('CSS Modules plugin missing from client config')
  }
  return plugin
}

describe('client bundle purity gate', () => {
  const resolveId = purityResolveId()

  it('leaves exact baseline externals and ordinary third-party imports alone', () => {
    expect(resolveId('coding-client-ui-slots')).toBeNull()
    expect(resolveId('coding-client-ui-primitives')).toBeNull()
    expect(resolveId('coding-client-runtime/client')).toBeNull()
    expect(resolveId('@deepseek-ai/cordis')).toBeNull()
    expect(resolveId('react')).toBeNull()
    expect(resolveId('zod')).toBeNull()
    expect(resolveId('@other-vendor/plugin')).toBeNull()
    expect(resolveId('codingish-library')).toBeNull()
  })

  it('只允许工作台内联 DockKit 的纯布局算法，不能把 UI 或整个插件打进产物', () => {
    const workbench = purityResolveId('coding-client-ui-open-in-app')
    const id = '@deepseek-ai/dsh-client-ui-dockkit'
    expect(workbench(`${id}/src/client/engine/planner.ts`)).toBeNull()
    expect(() => resolveId(`${id}/src/client/engine/planner.ts`)).toThrow(/purity/u)
    expect(() => workbench(`${id}/client`)).toThrow(/purity/u)
    expect(() => workbench(`${id}/src/client/components/DockSurface.tsx`)).toThrow(/purity/u)
  })

  it('文件插件的源码适配入口只供工作台使用，保留原插件入口的隔离', () => {
    const workbench = purityResolveId('coding-client-ui-open-in-app')
    const id = '@deepseek-ai/dsh-client-ui-sidebar-files'
    expect(workbench(`${id}/coding`)).toBeNull()
    expect(workbench('@deepseek-ai/dsh-util-workspace-path')).toBeNull()
    expect(() => resolveId(`${id}/coding`)).toThrow(/purity/u)
    expect(() => workbench(`${id}/client`)).toThrow(/purity/u)
    expect(() => workbench(`${id}/src/client/FileTree.tsx`)).toThrow(/purity/u)
  })

  it('allows vendored libraries but not unrequested subpaths of shared modules', () => {
    expect(resolveId('@deepseek-ai/cosmokit')).toBeNull()
    expect(resolveId('@deepseek-ai/schemastery/core')).toBeNull()
    expect(() => resolveId('coding-client-ui-primitives/client')).toThrow(/purity/)
    expect(() => resolveId('coding-client-runtime/client/nested')).toThrow(/purity/)
  })

  it('rejects the retired web-react platform package', () => {
    expect(() => resolveId('coding-client-web-react')).toThrow(/purity/)
    expect(() => resolveId('coding-client-web-react/store')).toThrow(/purity/)
  })

  it('lets inline-safe wire layers inline', () => {
    expect(resolveId('coding-host-apiproxy/api')).toBeNull()
    expect(resolveId('coding-session/surface')).toBeNull()
    expect(resolveId('coding-brand')).toBeNull()
  })

  it.each(['coding-ppt-model', 'coding-mcp-config'])('只内联 %s 的纯数据入口', (name) => {
    expect(resolveId(name)).toBeNull()
    expect(() => resolveId(`${name}/invariant`)).toThrow(/purity/)
  })

  it('lets exact generated Remote contributions inline without admitting their package implementation', () => {
    expect(resolveId('coding-goal/remote')).toBeNull()
    expect(() => resolveId('coding-goal')).toThrow(/purity/)
    expect(() => resolveId('coding-goal/client')).toThrow(/purity/)
    expect(() => resolveId('coding-goal/remote/nested')).toThrow(/purity/)
  })

  it('rejects unrequested coding-* and @deepseek-ai/* value imports', () => {
    expect(() => resolveId('coding-agent')).toThrow(/purity/)
    expect(() => resolveId('coding-client-web')).toThrow(/purity/)
    expect(() => resolveId('@deepseek-ai/unrequested')).toThrow(/purity/)
  })

  it('inlines only the browser-safe open-in-app wire subpath', () => {
    expect(resolveId('coding-host-open-in-app/shared')).toBeNull()
    expect(() => resolveId('coding-host-open-in-app')).toThrow(/purity/)
  })

  it('throws on cross-plugin value imports — bare plugin names and /client subpaths alike', () => {
    expect(() => resolveId('coding-client-connection')).toThrow(/purity/)
    expect(() => resolveId('coding-client-runtime')).toThrow(/purity/)
    expect(() => resolveId('coding-client-ui-layout/client')).toThrow(/purity/)
  })

  it('admits the parser-preloaded runtime for every dynamic bundle', () => {
    expect(resolveId('coding-client-runtime/client')).toBeNull()
    const withoutRequest = purityResolveId('coding-client-ui-goal')
    expect(withoutRequest('coding-client-runtime/client')).toBeNull()
  })

  it('externalizes the baseline independently of each package manifest', () => {
    const requesting = clientConfigs()[0]?.deps as { neverBundle: (specifier: string) => boolean }
    const plain = clientConfigs('coding-client-connection')[0]?.deps as {
      neverBundle: (specifier: string) => boolean
    }

    expect(requesting.neverBundle('react')).toBe(true)
    expect(requesting.neverBundle('zod')).toBe(false)
    expect(plain.neverBundle('react')).toBe(true)
    expect(plain.neverBundle('coding-client-runtime/client')).toBe(true)
  })
})

describe('client bundle module requests', () => {
  it('requests what the declaration lists', () => {
    const requests = requestedExternals('coding-client-fixture', {
      external: ['react', 'react/jsx-runtime', 'coding-client-ui-slots'],
    })

    expect([...requests].sort()).toEqual([
      'coding-client-ui-slots', 'react', 'react/jsx-runtime',
    ])
  })

  it('requests nothing when the declaration is absent', () => {
    expect(requestedExternals('coding-client-fixture', {}).size).toBe(0)
  })

  it('rejects a malformed declaration instead of reading past it', () => {
    expect(() => requestedExternals('coding-client-fixture', { external: 'react' }))
      .toThrow(/dsh\.client\.external must be a string array/)
  })
})

describe('client bundle debug artifacts', () => {
  it('emits source maps for plugin TS and TSX outside the Vite module graph', () => {
    const configs = clientConfigs()
    expect(configs[0]?.sourcemap).toBe(true)
  })

  it('maps first-party sources to their repository package paths', () => {
    const configs = clientConfigs('coding-client-ui-goal')
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const source = transform('../src/client/GoalBar.tsx', clientSourceMapPath('client/ui-goal'))
    expect(source).toBe('../../../packages/client/ui-goal/src/client/GoalBar.tsx')
    const resolved = new URL(source, 'https://dsh.test/plugins/coding-client-ui-goal/client.js.map')
    expect(resolved.pathname).toBe('/packages/client/ui-goal/src/client/GoalBar.tsx')
  })

  it('maps dual-face host sources to the host package group', () => {
    const configs = clientConfigs('coding-host-directory-picker-native')
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const source = transform('../src/client/index.ts', clientSourceMapPath('host/directory-picker-native'))
    expect(source).toBe('../../../packages/host/directory-picker-native/src/client/index.ts')
  })

  it('maps inlined workspace sources to packages and leaves dependencies outside it unchanged', () => {
    const configs = clientConfigs('coding-client-connection')
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const sourceMapPath = clientSourceMapPath('client/connection')
    const workspaceSource = transform('../../../host/apiproxy/src/api/rpc.ts', sourceMapPath)
    expect(workspaceSource).toBe('../../../packages/host/apiproxy/src/api/rpc.ts')
    const resolved = new URL(workspaceSource, 'https://dsh.test/plugins/coding-client-connection/client.js.map')
    expect(resolved.pathname).toBe('/packages/host/apiproxy/src/api/rpc.ts')

    const dependencySource = '../../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/index.js'
    expect(transform(dependencySource, sourceMapPath)).toBe(dependencySource)
  })
})

describe('client bundle CSS Modules watch graph', () => {
  it('registers the physical stylesheet read behind a virtual module', async () => {
    const plugin = cssModulePlugin()
    const importer = fileURLToPath(new URL(
      '../packages/client/ui-conversation/src/client/queue/QueueDock.tsx',
      import.meta.url,
    ))
    const stylesheet = fileURLToPath(new URL(
      '../packages/client/ui-conversation/src/client/queue/QueueDock.module.css',
      import.meta.url,
    ))
    const virtualId = plugin.resolveId?.('./QueueDock.module.css', importer)
    if (virtualId === null || virtualId === undefined) throw new Error('CSS Modules import was not resolved')
    const addWatchFile = vi.fn()

    await plugin.load?.call({ addWatchFile }, virtualId)

    expect(addWatchFile).toHaveBeenCalledExactlyOnceWith(stylesheet)
  })
})

type ClientFactory = (require: (id: string) => never) => {
  staticAsset: string
  loadScene: () => Promise<string>
}

describe('client bundle single factory', () => {
  it('disables code splitting for development and Client build faces', () => {
    const bundle = clientBundle(REQUESTING_PACKAGE, ['lib/types/index.js'])
    for (const face of [undefined, 'client'] as const) {
      const configs = bundle({ env: face === undefined ? {} : { DSH_BUILD_FACE: face } })
      const outputOptions = configs.find(config => config.platform === 'browser')?.outputOptions
      if (typeof outputOptions !== 'object' || outputOptions === null) {
        throw new Error('client output options missing')
      }
      expect(outputOptions.codeSplitting).toBe(false)
    }
  })

  it('inlines a module shared by static and dynamic imports into the loader factory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-client-single-factory-'))
    try {
      await writeFile(join(root, 'asset-loader.js'), 'export const asset = "shared asset"\n')
      await writeFile(join(root, 'scene3d-lazy.js'), `
import { asset } from './asset-loader.js'
export const scene = 'lazy ' + asset
`)
      await writeFile(join(root, 'index.js'), `
import { asset } from './asset-loader.js'
export const staticAsset = asset
export async function loadScene() {
  return (await import('./scene3d-lazy.js')).scene
}
`)

      const browser = clientConfigs()[0]
      if (browser === undefined) throw new Error('client config missing')
      const bundles = await build({
        ...browser,
        config: false,
        cwd: root,
        entry: { client: join(root, 'index.js') },
        outDir: join(root, 'lib'),
      })
      try {
        expect((await readdir(join(root, 'lib'))).sort()).toEqual(['client.js', 'client.js.map'])
        const source = await readFile(join(root, 'lib/client.js'), 'utf8')
        let factory: ClientFactory | undefined
        let registrations = 0
        runInNewContext(source, {
          window: {
            __ModuleLoader__: {
              load: (module: { id: string; factory: ClientFactory }) => {
                registrations += 1
                expect(module.id).toBe(REQUESTING_PACKAGE)
                factory = module.factory
              },
            },
          },
        })
        expect(registrations).toBe(1)
        if (factory === undefined) throw new Error('client bundle did not register its factory')
        const unknownModule = (id: string): never => { throw new Error(`unknown module-table request: ${id}`) }
        const exports = factory(unknownModule)
        expect(exports.staticAsset).toBe('shared asset')
        await expect(exports.loadScene()).resolves.toBe('lazy shared asset')
      } finally {
        for (const bundle of bundles) await bundle[Symbol.asyncDispose]()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
})
