import { DE_MESSAGES } from './i18n/de'
import { EN_MESSAGES, type MessageCatalog, type MessageKey } from './i18n/en'
import { ES_MESSAGES } from './i18n/es'
import { FR_MESSAGES } from './i18n/fr'
import { JA_MESSAGES } from './i18n/ja'
import { KO_MESSAGES } from './i18n/ko'
import { PT_MESSAGES } from './i18n/pt'
import { RU_MESSAGES } from './i18n/ru'
import { TR_MESSAGES } from './i18n/tr'
import { ZH_CN_MESSAGES } from './i18n/zh-CN'
import { ZH_HANT_MESSAGES } from './i18n/zh-Hant'
import { isPinReasonCode, type PinReasonCode } from './protocol'

export type { MessageKey }

/** Locales supported by the Global Pins sidebar UI: the official Orca UI languages. */
export type SupportedLocale =
  | 'en'
  | 'zh-CN'
  | 'zh-Hant'
  | 'ja'
  | 'ko'
  | 'de'
  | 'es'
  | 'fr'
  | 'pt'
  | 'ru'
  | 'tr'

export const DEFAULT_LOCALE: SupportedLocale = 'en'

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  'en',
  'zh-CN',
  'zh-Hant',
  'ja',
  'ko',
  'de',
  'es',
  'fr',
  'pt',
  'ru',
  'tr'
]

export type MessageParamValue = string | number
export type MessageParams = Readonly<Record<string, MessageParamValue | undefined>>

/** Complete typed message catalogs for all supported locales. */
export const MESSAGES: Readonly<Record<SupportedLocale, MessageCatalog>> = {
  en: EN_MESSAGES,
  'zh-CN': ZH_CN_MESSAGES,
  'zh-Hant': ZH_HANT_MESSAGES,
  ja: JA_MESSAGES,
  ko: KO_MESSAGES,
  de: DE_MESSAGES,
  es: ES_MESSAGES,
  fr: FR_MESSAGES,
  pt: PT_MESSAGES,
  ru: RU_MESSAGES,
  tr: TR_MESSAGES
}

/** Exhaustive mapping from every stable protocol reason code to its catalog key. */
export const REASON_MESSAGE_KEYS: Readonly<Record<PinReasonCode, MessageKey>> = {
  invalid_params: 'reason.invalid_params',
  not_saved: 'reason.not_saved',
  not_found: 'reason.not_found',
  workspace_missing: 'reason.workspace_missing',
  no_live_terminal: 'reason.no_live_terminal',
  ambiguous_target: 'reason.ambiguous_target',
  truncated_lookup: 'reason.truncated_lookup',
  sessions_unsupported: 'reason.sessions_unsupported',
  focus_unsupported: 'reason.focus_unsupported',
  focus_not_confirmed: 'reason.focus_not_confirmed',
  permission_denied: 'reason.permission_denied',
  timeout: 'reason.timeout',
  rate_limited: 'reason.rate_limited',
  host_unavailable: 'reason.host_unavailable',
  corrupt_storage: 'reason.corrupt_storage',
  unsupported_version: 'reason.unsupported_version',
  size_limit_exceeded: 'reason.size_limit_exceeded',
  cancelled: 'reason.cancelled',
  action_failed: 'reason.action_failed'
}

/** Languages with one catalog for every script and region. Chinese is resolved separately. */
const LOCALE_BY_LANGUAGE: ReadonlyMap<string, SupportedLocale> = new Map<string, SupportedLocale>([
  ['en', 'en'],
  ['ja', 'ja'],
  ['ko', 'ko'],
  ['de', 'de'],
  ['es', 'es'],
  ['fr', 'fr'],
  ['pt', 'pt'],
  ['ru', 'ru'],
  ['tr', 'tr']
])

const TRADITIONAL_CHINESE_REGIONS: ReadonlySet<string> = new Set(['tw', 'hk', 'mo'])

const EXTLANG_RE = /^[a-z]{3}$/
const SCRIPT_RE = /^[a-z]{4}$/
const REGION_RE = /^(?:[a-z]{2}|[0-9]{3})$/
const VARIANT_RE = /^(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3})$/
const SINGLETON_RE = /^[a-z0-9]$/
const EXTENSION_SUBTAG_RE = /^[a-z0-9]{2,8}$/
const PRIVATE_USE_SUBTAG_RE = /^[a-z0-9]{1,8}$/
const PLACEHOLDER_RE = /\{([A-Za-z0-9_]+)\}/g

/**
 * Resolves a BCP-47 locale tag from `window.orca.locale` to a supported UI locale.
 *
 * Chinese follows Orca's own rules. An explicit script takes precedence over region: `Hans`
 * selects `zh-CN`, `Hant` selects `zh-Hant`, and any other script falls back to `en`. Without
 * a script, `TW`, `HK` and `MO` select `zh-Hant`; bare `zh` and every other region select `zh-CN`.
 * Other supported languages match on the language subtag alone, whatever the script or region.
 * Unsupported languages and empty or malformed tags fall back to `en`.
 */
export function resolveLocale(tag?: string | null): SupportedLocale {
  if (typeof tag !== 'string') {
    return DEFAULT_LOCALE
  }

  const trimmed = tag.trim()
  if (trimmed.length === 0) {
    return DEFAULT_LOCALE
  }

  const subtags = trimmed.split(/[-_]/).map((part) => part.toLowerCase())
  if (subtags.some((part) => part.length === 0)) {
    return DEFAULT_LOCALE
  }

  const language = subtags[0]
  if (language !== 'zh' && !LOCALE_BY_LANGUAGE.has(language)) {
    return DEFAULT_LOCALE
  }

  let index = 1

  // Optional BCP-47 extended language subtags (up to 3 three-letter subtags, e.g. zh-cmn-Hans-CN).
  let extlangCount = 0
  while (index < subtags.length && extlangCount < 3 && EXTLANG_RE.test(subtags[index])) {
    index += 1
    extlangCount += 1
  }

  // Optional script subtag (4 letters); explicit script takes precedence over region.
  let script: string | undefined
  if (index < subtags.length && SCRIPT_RE.test(subtags[index])) {
    script = subtags[index]
    index += 1
  }

  // Optional region subtag (2 letters or 3 digits).
  let region: string | undefined
  if (index < subtags.length && REGION_RE.test(subtags[index])) {
    region = subtags[index]
    index += 1
  }

  // Optional variant subtags.
  while (index < subtags.length && VARIANT_RE.test(subtags[index])) {
    index += 1
  }

  // Optional BCP-47 singleton extensions and private-use subtags.
  const seenExtensions = new Set<string>()
  while (index < subtags.length) {
    const singleton = subtags[index]
    if (!SINGLETON_RE.test(singleton)) {
      return DEFAULT_LOCALE
    }
    index += 1

    if (singleton === 'x') {
      let privateCount = 0
      while (index < subtags.length && PRIVATE_USE_SUBTAG_RE.test(subtags[index])) {
        index += 1
        privateCount += 1
      }
      if (privateCount === 0 || index !== subtags.length) {
        return DEFAULT_LOCALE
      }
      break
    }

    if (seenExtensions.has(singleton)) {
      return DEFAULT_LOCALE
    }
    seenExtensions.add(singleton)

    let extCount = 0
    while (index < subtags.length && EXTENSION_SUBTAG_RE.test(subtags[index])) {
      index += 1
      extCount += 1
    }
    if (extCount === 0) {
      return DEFAULT_LOCALE
    }
  }

  if (language !== 'zh') {
    return LOCALE_BY_LANGUAGE.get(language) ?? DEFAULT_LOCALE
  }

  if (script !== undefined) {
    return script === 'hans' ? 'zh-CN' : script === 'hant' ? 'zh-Hant' : DEFAULT_LOCALE
  }

  return region !== undefined && TRADITIONAL_CHINESE_REGIONS.has(region) ? 'zh-Hant' : 'zh-CN'
}

function lookupTemplate(locale: SupportedLocale, key: MessageKey): string {
  const catalog = Object.prototype.hasOwnProperty.call(MESSAGES, locale)
    ? MESSAGES[locale]
    : undefined
  const localized =
    catalog && Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined
  if (typeof localized === 'string' && localized.length > 0) {
    return localized
  }

  const fallback = Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)
    ? EN_MESSAGES[key]
    : undefined
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : String(key)
}

function interpolate(template: string, params?: MessageParams): string {
  if (!params) {
    return template
  }

  // Single-pass function replacer preserves host-supplied values verbatim (including `$` and `{...}`).
  return template.replace(PLACEHOLDER_RE, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) {
      return match
    }
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

/** Formats a typed message key for `locale` with named interpolation and English fallback. */
export function t(locale: SupportedLocale, key: MessageKey, params?: MessageParams): string {
  return interpolate(lookupTemplate(locale, key), params)
}

/** Returns the catalog key for a protocol reason code, falling back to `reason.action_failed`. */
export function reasonMessageKey(reason: PinReasonCode | string | null | undefined): MessageKey {
  return isPinReasonCode(reason) ? REASON_MESSAGE_KEYS[reason] : REASON_MESSAGE_KEYS.action_failed
}

/** Formats a stable worker reason code into a localized, actionable explanation. */
export function formatReason(
  locale: SupportedLocale,
  reason: PinReasonCode | string | null | undefined
): string {
  return t(locale, reasonMessageKey(reason))
}

/** Alias of `formatReason` for callers referencing `formatReasonCode`. */
export const formatReasonCode = formatReason

export type Translator = {
  readonly locale: SupportedLocale
  t: (key: MessageKey, params?: MessageParams) => string
  formatReason: (reason: PinReasonCode | string | null | undefined) => string
  formatReasonCode: (reason: PinReasonCode | string | null | undefined) => string
}

/** Creates a locale-bound translator from `window.orca.locale`. */
export function createTranslator(localeTag?: string | null): Translator {
  const locale = resolveLocale(localeTag)
  const format = (reason: PinReasonCode | string | null | undefined): string =>
    formatReason(locale, reason)

  return {
    locale,
    t: (key, params) => t(locale, key, params),
    formatReason: format,
    formatReasonCode: format
  }
}
