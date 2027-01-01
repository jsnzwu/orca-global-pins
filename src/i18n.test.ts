import { assert, test } from 'orca/testing'
import {
  createTranslator,
  DEFAULT_LOCALE,
  formatReason,
  formatReasonCode,
  MESSAGES,
  REASON_MESSAGE_KEYS,
  reasonMessageKey,
  resolveLocale,
  SUPPORTED_LOCALES,
  t,
  type MessageKey,
  type SupportedLocale
} from './i18n'
import { PIN_REASON_CODES, type PinReasonCode } from './protocol'

function extractPlaceholders(template: string): string[] {
  const names = new Set<string>()
  const re = /\{([A-Za-z0-9_]+)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(template)) !== null) {
    names.add(match[1])
  }
  return [...names].sort()
}

test('SUPPORTED_LOCALES lists the 11 official Orca UI languages', () => {
  assert.equal(DEFAULT_LOCALE, 'en')
  assert.deepEqual(
    [...SUPPORTED_LOCALES],
    ['en', 'zh-CN', 'zh-Hant', 'ja', 'ko', 'de', 'es', 'fr', 'pt', 'ru', 'tr']
  )
  assert.deepEqual(Object.keys(MESSAGES).sort(), [...SUPPORTED_LOCALES].sort())
})

test('resolveLocale resolves BCP-47 tags for every supported locale with script precedence', () => {
  const expected: Record<SupportedLocale, Array<string | null | undefined>> = {
    en: [
      'en',
      'EN',
      'en-US',
      'en-GB',
      'en-Latn-US',
      // Chinese in a script other than Hans or Hant.
      'zh-Latn-CN',
      'zh-Bopo-TW',
      // Unsupported or unknown languages.
      'it',
      'it-IT',
      'nl-NL',
      'uk-UA',
      'xx',
      'yue-HK',
      'constructor',
      '__proto__',
      // Missing or malformed tags.
      '',
      '   ',
      null,
      undefined,
      '123',
      'zh--CN',
      'zh__CN',
      '-zh-CN',
      'zh-CN-',
      'zh-CN!',
      'zh-CN-US',
      'zh-Hans-Hant',
      'zh-CN-u',
      'zh-x',
      'ja-',
      'ja--JP',
      'de_DE.UTF-8',
      'de-DE-AT',
      'fr-FR-u',
      'pt-BR!',
      'ko-Kore-Hang',
      'es-u-nu-latn-u-ca-gregory'
    ],
    'zh-CN': [
      'zh',
      'ZH',
      ' zh ',
      'zh-CN',
      'zh-cn',
      'zh_CN',
      'ZH_cn',
      ' zh-CN ',
      'zh-SG',
      'zh_sg',
      'zh-MY',
      'zh-US',
      'zh-cmn-CN',
      'zh-Hans',
      'zh-hans',
      'zh_Hans',
      'zh-Hans-CN',
      'zh-Hans-TW',
      'zh-Hans-HK',
      'zh-Hans-MO',
      'zh-Hans-SG',
      'zh-Hans-US',
      'zh-cmn-Hans-CN',
      'zh-Hans-CN-u-nu-latn',
      'zh-CN-x-custom',
      // Private-use subtags carry no script or region.
      'zh-x-tw',
      'zh-x-hant'
    ],
    'zh-Hant': [
      'zh-Hant',
      'zh-hant',
      'zh_Hant',
      'zh-Hant-TW',
      'zh-Hant-HK',
      'zh-Hant-MO',
      'zh-Hant-CN',
      'zh-Hant-SG',
      'zh-cmn-Hant-CN',
      'zh-TW',
      'zh_TW',
      'ZH-tw',
      'zh-HK',
      'zh-MO',
      'zh-yue-HK',
      'zh-TW-u-ca-roc',
      'zh-Hant-TW-x-hans'
    ],
    ja: ['ja', 'JA', 'ja-JP', 'ja_JP', 'ja-Jpan-JP', 'ja-JP-u-ca-japanese'],
    ko: ['ko', 'ko-KR', 'ko_KR', 'ko-KP', 'ko-Kore-KR'],
    de: ['de', 'de-DE', 'de-AT', 'de-CH', 'de-CH-1996', 'de-DE-u-co-phonebk'],
    es: ['es', 'es-ES', 'es-MX', 'es-419', 'es_AR'],
    fr: ['fr', 'fr-FR', 'fr-CA', 'fr-BE', 'fr_CH'],
    pt: ['pt', 'pt-BR', 'pt-PT', 'pt_br', 'pt-AO'],
    ru: ['ru', 'ru-RU', 'ru-KZ', 'ru-Cyrl-RU', 'ru-Latn'],
    tr: ['tr', 'tr-TR', 'tr-CY', 'tr_TR']
  }

  for (const locale of SUPPORTED_LOCALES) {
    for (const tag of expected[locale]) {
      assert.equal(
        resolveLocale(tag),
        locale,
        `expected tag ${JSON.stringify(tag)} to resolve to '${locale}'`
      )
    }
  }
})

test('REASON_MESSAGE_KEYS and formatReason exhaustively cover all PIN_REASON_CODES', () => {
  const mappedCodes = Object.keys(REASON_MESSAGE_KEYS).sort()
  const protocolCodes = [...PIN_REASON_CODES].sort()
  assert.deepEqual(mappedCodes, protocolCodes)
  assert.equal(protocolCodes.length, 19)

  for (const code of PIN_REASON_CODES) {
    const key = reasonMessageKey(code)
    assert.equal(key, REASON_MESSAGE_KEYS[code])

    const enMessage = formatReason('en', code)
    const zhMessage = formatReason('zh-CN', code)

    assert.equal(formatReasonCode('en', code), enMessage)
    assert.equal(formatReasonCode('zh-CN', code), zhMessage)

    assert.ok(enMessage.trim().length > 0, `empty en reason for ${code}`)
    assert.ok(zhMessage.trim().length > 0, `empty zh-CN reason for ${code}`)
    assert.notEqual(enMessage, zhMessage, `expected distinct en and zh-CN reason for ${code}`)
    assert.equal(
      extractPlaceholders(enMessage).length,
      0,
      `unexpected placeholder in en reason for ${code}: ${enMessage}`
    )
    assert.equal(
      extractPlaceholders(zhMessage).length,
      0,
      `unexpected placeholder in zh-CN reason for ${code}: ${zhMessage}`
    )
  }

  // Unknown or missing runtime reason codes safely fall back to action_failed.
  assert.equal(reasonMessageKey('future_unknown_code'), 'reason.action_failed')
  assert.equal(reasonMessageKey(undefined), 'reason.action_failed')
  assert.equal(reasonMessageKey(null), 'reason.action_failed')
  assert.equal(formatReason('en', 'future_unknown_code'), formatReason('en', 'action_failed'))
  assert.equal(formatReason('zh-CN', undefined), formatReason('zh-CN', 'action_failed'))
})

test('every catalog has full key parity, non-empty strings and matching placeholders', () => {
  const enKeys = Object.keys(MESSAGES.en).sort() as MessageKey[]

  for (const locale of SUPPORTED_LOCALES) {
    const catalog = MESSAGES[locale]
    assert.deepEqual(Object.keys(catalog).sort(), enKeys, `key mismatch for ${locale}`)

    for (const key of enKeys) {
      const value = catalog[key]
      assert.equal(typeof value, 'string', `non-string ${locale} message for ${key}`)
      assert.ok(value.trim().length > 0, `empty ${locale} message for ${key}`)
      assert.equal(value, value.trim(), `untrimmed ${locale} message for ${key}`)
      assert.deepEqual(
        extractPlaceholders(value),
        extractPlaceholders(MESSAGES.en[key]),
        `placeholder mismatch in ${locale} for ${key}`
      )
      // No stray or malformed braces outside the named placeholders.
      assert.ok(
        !/[{}]/.test(value.replace(/\{[A-Za-z0-9_]+\}/g, '')),
        `malformed placeholder in ${locale} for ${key}`
      )
    }
  }
})

test('every non-English catalog translates its messages', () => {
  // Layout-only templates, and words that some languages share with English.
  const formatOnlyKeys = new Set<MessageKey>([
    'context.workspaceHost',
    'context.projectWorkspace',
    'context.kindAndWorkspace',
    'context.harnessKind',
    'context.withDisambiguator'
  ])
  const sameAsEnglish: Partial<Record<SupportedLocale, readonly MessageKey[]>> = {
    de: ['kind.terminal'],
    es: ['kind.terminal'],
    fr: ['kind.session', 'kind.terminal'],
    pt: ['kind.terminal'],
    tr: ['kind.terminal']
  }

  for (const locale of SUPPORTED_LOCALES.filter((candidate) => candidate !== 'en')) {
    const untranslated = (Object.keys(MESSAGES.en) as MessageKey[]).filter(
      (key) => !formatOnlyKeys.has(key) && MESSAGES[locale][key] === MESSAGES.en[key]
    )
    assert.deepEqual(untranslated.sort(), [...(sameAsEnglish[locale] ?? [])].sort(), locale)
  }
})

test('createTranslator localizes the panel title for all 11 languages', () => {
  const titles: Array<[string, SupportedLocale, string]> = [
    ['en-US', 'en', 'Global Pins'],
    ['zh', 'zh-CN', '全局置顶'],
    ['zh-TW', 'zh-Hant', '全域置頂'],
    ['ja-JP', 'ja', 'グローバルピン'],
    ['ko-KR', 'ko', '글로벌 고정'],
    ['de-DE', 'de', 'Globale Pins'],
    ['es-MX', 'es', 'Fijados globales'],
    ['fr-FR', 'fr', 'Épingles globales'],
    ['pt-BR', 'pt', 'Fixados globais'],
    ['ru-RU', 'ru', 'Все закрепления'],
    ['tr-TR', 'tr', 'Genel Sabitlemeler']
  ]
  assert.deepEqual(
    titles.map(([, locale]) => locale),
    [...SUPPORTED_LOCALES]
  )

  for (const [tag, locale, title] of titles) {
    const translator = createTranslator(tag)
    assert.equal(translator.locale, locale)
    assert.equal(translator.t('panel.title'), title)
    for (const code of PIN_REASON_CODES) {
      assert.equal(translator.formatReason(code), MESSAGES[locale][REASON_MESSAGE_KEYS[code]])
    }
  }
})

test('t preserves host-provided names verbatim during named interpolation', () => {
  const trickyLabel = 'build $& $$ $1 {workspace} 日本語 🚀'
  const longWorkspace = `proj-${'alpha-'.repeat(35)}end`

  const enAccessible = t('en', 'aria.jumpTarget', {
    kind: t('en', 'kind.session'),
    label: trickyLabel,
    workspace: longWorkspace
  })
  assert.equal(enAccessible, `Jump to Session ${trickyLabel} in ${longWorkspace}`)

  const zhAccessible = t('zh-CN', 'aria.jumpTarget', {
    kind: t('zh-CN', 'kind.session'),
    label: trickyLabel,
    workspace: longWorkspace
  })
  assert.equal(zhAccessible, `跳转到 ${longWorkspace} 中的会话 ${trickyLabel}`)

  // Numeric interpolation and zero values.
  assert.equal(t('en', 'panel.pinnedHeading', { count: 0 }), 'Pinned (0)')
  assert.equal(t('zh-CN', 'panel.pinnedHeading', { count: 12 }), '已固定（12）')
  assert.equal(t('en', 'pagination.indicator', { page: 2, total: 5 }), 'Page 2 of 5')
  assert.equal(t('zh-CN', 'pagination.indicator', { page: 2, total: 5 }), '第 2 / 5 页')

  // Omitted/undefined values leave placeholder intact and never read Object.prototype properties.
  assert.equal(t('en', 'notice.pinAdded', {}), 'Pinned {label}.')
  assert.equal(t('en', 'notice.pinAdded', { label: undefined }), 'Pinned {label}.')
  assert.equal(
    t('en', 'aria.pinSelected', { label: 'main', workspace: 'repo' }),
    'Pin main from repo'
  )
})

test('createTranslator binds resolved locale and t falls back cleanly to English', () => {
  const zhTranslator = createTranslator('zh-Hans-TW')
  assert.equal(zhTranslator.locale, 'zh-CN')
  assert.equal(zhTranslator.t('panel.title'), '全局置顶')
  assert.equal(
    zhTranslator.formatReason('focus_not_confirmed'),
    MESSAGES['zh-CN']['reason.focus_not_confirmed']
  )
  assert.equal(
    zhTranslator.formatReasonCode('sessions_unsupported'),
    MESSAGES['zh-CN']['reason.sessions_unsupported']
  )

  const enTranslator = createTranslator('zh-Latn-CN')
  assert.equal(enTranslator.locale, 'en')
  assert.equal(enTranslator.t('panel.title'), 'Global Pins')
  assert.equal(
    enTranslator.formatReason('corrupt_storage'),
    MESSAGES.en['reason.corrupt_storage']
  )

  // Runtime fallback to English for an unknown locale value or missing key.
  assert.equal(t('fr-FR' as SupportedLocale, 'action.jump'), 'Jump')
  assert.equal(
    t('fr-FR' as SupportedLocale, 'notice.pinAdded', { label: 'api' }),
    'Pinned api.'
  )
  assert.equal(t('zh-CN', 'nonexistent.key' as MessageKey), 'nonexistent.key')

  // Compile-time check: every PinReasonCode is assignable to formatReason.
  const sampleReason: PinReasonCode = 'truncated_lookup'
  assert.ok(enTranslator.formatReason(sampleReason).includes('Refresh'))

  // Reorder and collapsible section localization in en and zh-CN.
  assert.equal(
    enTranslator.t('notice.pinReordered', { label: 'API', position: 2, total: 5 }),
    'Moved API to position 2 of 5.'
  )
  assert.equal(
    zhTranslator.t('notice.pinReordered', { label: 'API', position: 2, total: 5 }),
    '已将 API 移动到第 2 / 5 位。'
  )
  assert.equal(enTranslator.t('aria.expandSection', { section: 'Add a pin' }), 'Expand Add a pin')
  assert.equal(zhTranslator.t('aria.collapseSection', { section: '已固定（3）' }), '折叠已固定（3）')

  // Unpin confirmation dialog localization in en and zh-CN.
  assert.equal(enTranslator.t('dialog.unpinTitle'), 'Unpin this target?')
  assert.equal(enTranslator.t('action.confirmUnpin'), 'Confirm Unpin')
  assert.equal(enTranslator.t('action.cancelUnpin'), 'Cancel')
  assert.equal(
    enTranslator.t('aria.confirmUnpin', { kind: 'Terminal', label: 'dev', workspace: 'alpha-main' }),
    'Confirm unpinning Terminal dev from alpha-main'
  )
  assert.equal(zhTranslator.t('dialog.unpinTitle'), '取消固定此目标？')
  assert.equal(zhTranslator.t('action.confirmUnpin'), '确认取消固定')
  assert.equal(zhTranslator.t('action.cancelUnpin'), '取消')
  assert.equal(
    zhTranslator.t('aria.confirmUnpin', { kind: '终端', label: 'dev', workspace: 'alpha-main' }),
    '确认取消固定来自 alpha-main 的终端 dev'
  )

  // Status labels (preserving Chinese 等待中) and harness/kind icon labels.
  assert.equal(enTranslator.t('agentState.waiting'), 'Waiting')
  assert.equal(zhTranslator.t('agentState.waiting'), '等待中')
  assert.equal(enTranslator.t('agentState.working'), 'Working')
  assert.equal(zhTranslator.t('agentState.working'), '运行中')
  assert.equal(enTranslator.t('agentState.done'), 'Done')
  assert.equal(zhTranslator.t('agentState.done'), '已完成')
  assert.equal(enTranslator.t('agentState.blocked'), 'Blocked')
  assert.equal(zhTranslator.t('agentState.blocked'), '已阻塞')
  assert.equal(
    enTranslator.t('context.harnessKind', { harness: 'Claude', kind: enTranslator.t('kind.session') }),
    'Claude · Session'
  )
  assert.equal(
    zhTranslator.t('context.harnessKind', {
      harness: 'Antigravity',
      kind: zhTranslator.t('kind.session')
    }),
    'Antigravity · 会话'
  )
})
