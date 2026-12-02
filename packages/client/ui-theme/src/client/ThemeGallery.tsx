/**
 * 主题外观页面：设置里的「主题外观」分区。
 *
 * 上半部分是内置三项外观（跟随系统／浅色／深色）；下半部分是随包提供的
 * 七套主题——轴伊两套带界面截图，dsh-Go 五套带标识字形。点一行即切换，
 * 选择写进设置文档，重启后仍是同一套；带底纹的主题会连同纹理一起生效。
 */
import clsx from 'clsx'
import type {
  InjectFace, PropsLocale, PropsRuntime, PropsStore,
} from 'coding-client-ui-slots'
import { Pill } from 'coding-client-ui-primitives'
import { THEME_PREFERENCES, type ThemePreference } from '../theme-settings.ts'
import { THEME_ENTRIES } from './theme-entries.ts'
import type { ThemeGalleryInjected } from './controller.ts'
import type { createThemeGalleryStore } from './gallery-store.ts'
import css from './ThemeGallery.module.css'

/** 完整组件属性：运行期座位 + store + 本地化座位 + 注入面。 */
export type ThemeGalleryComponentProps =
  PropsRuntime<'settings.section'>
  & PropsStore<ReturnType<typeof createThemeGalleryStore>>
  & PropsLocale<'settings.theme'>
  & InjectFace<ThemeGalleryInjected>

/** 内置三项外观在页面上的呈现色（与设计基线一致）。 */
const BASE_PREVIEW: Record<ThemePreference, { background: string; text: string; accent: string }> = {
  system: {
    background: 'linear-gradient(120deg, #f6f7f9 0 50%, #15171b 50% 100%)',
    text: '#15171b',
    accent: '#5a6cff',
  },
  light: { background: '#ffffff', text: '#15171b', accent: '#5a6cff' },
  dark: { background: '#15171b', text: '#f5f6f8', accent: '#5a6cff' },
}

/** 来源分组的展示顺序与标题。 */
const SOURCES: readonly { source: 'joi' | 'dsh-go'; titleKey: 'source.joi' | 'source.dshGo' }[] = [
  { source: 'joi', titleKey: 'source.joi' },
  { source: 'dsh-go', titleKey: 'source.dshGo' },
]

/**
 * 渲染主题外观页面。
 * @param props - 本地化座位、页面状态与写操作。
 * @returns 页面元素树。
 */
export function ThemeGallery({ t, useStore, ...actions }: ThemeGalleryComponentProps) {
  const preference = useStore(s => s.preference)
  const scheme = useStore(s => s.scheme)

  return (
    <div className={css.page}>
      <header className={css.header}>
        <h2 className={css.title}>{t('page.title')}</h2>
        <p className={css.intro}>{t('page.intro')}</p>
      </header>

      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t('base.title')}</h3>
        <div className={css.baseRow}>
          {THEME_PREFERENCES.map((id) => {
            const selected = preference === id
            return (
              <button
                key={id}
                type="button"
                className={clsx(css.baseChoice, selected && css.baseChoiceOn)}
                aria-pressed={selected}
                onClick={() => { actions.selectTheme(id) }}
              >
                <span className={css.baseSwatch} style={{ background: BASE_PREVIEW[id].background }} aria-hidden="true" />
                <span className={css.baseLabel}>{t(`base.${id}`)}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 默认主题也是一个可选条目：不覆盖任何令牌，只跟随系统的明暗。 */}
      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t('source.default')}</h3>
        <ul className={css.list}>
          <li>
            <button
              type="button"
              className={clsx(css.row, preference === 'system' && css.rowActive)}
              aria-pressed={preference === 'system'}
              onClick={() => { actions.selectTheme('system') }}
            >
              <span className={css.swatch} style={{ background: BASE_PREVIEW.system.background }} aria-hidden="true">
                <span className={css.swatchAccent} style={{ background: BASE_PREVIEW.system.accent }} />
                <span className={css.swatchLine} style={{ background: BASE_PREVIEW.system.text }} />
              </span>
              <span className={css.rowText}>
                <span className={css.rowName}>{t('entry.default.name')}</span>
                <span className={css.rowMeta}>
                  <span className={css.rowSource}>{t('entry.default.hint')}</span>
                  <Pill className={css.rowTag}>{t('scheme.auto')}</Pill>
                </span>
              </span>
              {preference === 'system' && <span className={css.rowCurrent}>{t('action.current')}</span>}
            </button>
          </li>
        </ul>
      </section>

      {SOURCES.map(({ source, titleKey }) => {
        const entries = THEME_ENTRIES.filter(entry => entry.source === source)
        return (
          <section className={css.section} key={source}>
            <h3 className={css.sectionTitle}>{t(titleKey)}</h3>
            <ul className={css.list}>
              {entries.map((entry) => {
                const active = preference === entry.id
                // 跟随明暗的主题按当前方案挑截图；没有截图时退回配色块 + 字形。
                const image = entry.images[scheme] ?? entry.images.dark ?? entry.images.light
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className={clsx(css.row, active && css.rowActive)}
                      aria-pressed={active}
                      onClick={() => { actions.selectTheme(entry.id) }}
                    >
                      {image === undefined
                        ? (
                          <span
                            className={css.swatch}
                            style={{ background: entry.preview.background }}
                            aria-hidden="true"
                          >
                            <span className={css.swatchAccent} style={{ background: entry.preview.accent }} />
                            {entry.glyph === undefined
                              ? <span className={css.swatchLine} style={{ background: entry.preview.text }} />
                              : (
                                <span className={css.swatchGlyph} style={{ color: entry.preview.text }}>
                                  {entry.glyph}
                                </span>
                              )}
                          </span>
                        )
                        : <img className={css.thumb} src={image} alt="" aria-hidden="true" />}
                      <span className={css.rowText}>
                        <span className={css.rowName} title={entry.name}>{entry.name}</span>
                        <span className={css.rowMeta}>
                          <span className={css.rowSource}>{entry.attribution}</span>
                          <Pill className={css.rowTag}>{t('scheme.auto')}</Pill>
                        </span>
                      </span>
                      {active && <span className={css.rowCurrent}>{t('action.current')}</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
