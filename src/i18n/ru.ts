import type { MessageCatalog } from './en'

/** Russian catalog. Names follow a colon or a declined noun so they never need a case ending. */
export const RU_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Все закрепления',
  'panel.pinnedHeading': 'Закреплено ({count})',
  'panel.pinnedHeadingEmpty': 'Закреплено',
  'panel.currentWorkspaceHeading': 'Текущее рабочее пространство',
  'panel.addHeading': 'Добавить закрепление',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Рабочее пространство',
  'picker.workspacePlaceholder': 'Выберите рабочее пространство',
  'picker.candidateLabel': 'Цель',
  'picker.candidatePlaceholder': 'Выберите сессию или терминал',

  // Primary & secondary actions
  'action.pin': 'Закрепить',
  'action.jump': 'Перейти',
  'action.unpin': 'Открепить',
  'action.refresh': 'Обновить',
  'action.retry': 'Повторить',
  'action.reload': 'Перезагрузить',
  'action.dismiss': 'Скрыть',
  'action.keepPins': 'Оставить',
  'action.deletePins': 'Удалить закрепления',
  'action.cancelUnpin': 'Отмена',
  'action.confirmUnpin': 'Да, открепить',
  'action.reorder': 'Изменить порядок',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Закреплённые цели не найдены ({count})',
  'dialog.pruneBody': 'При обновлении эти сохранённые сессии или терминалы не нашлись в Orca. При удалении убираются только сохранённые закрепления: в Orca ничего не закрывается и не меняется. Если сервер или рабочее пространство недоступны лишь временно, оставьте закрепления и обновите список позже.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Открепить эту цель?',
  'dialog.unpinBody': 'Убрать это сохранённое закрепление из списка «Все закрепления»? Удаляется только сохранённый ярлык: сама сессия или терминал не закрывается и не меняется.',

  // Accessible labels with target context
  'aria.refreshPins': 'Обновить закреплённые цели',
  'aria.reloadPins': 'Перезагрузить сохранённые закрепления',
  'aria.selectWorkspace': 'Выберите рабочее пространство, чтобы просмотреть цели для закрепления',
  'aria.selectCandidate': 'Выберите в рабочем пространстве {workspace} активную сессию или терминал для закрепления',
  'aria.pinSelected': 'Закрепить: {label}, {workspace}',
  'aria.pinSelectedGeneric': 'Закрепить выбранную цель',
  'aria.quickPinTarget': 'Закрепить: {kind} {label}, {workspace}',
  'aria.jumpTarget': 'Перейти: {kind} {label}, {workspace}',
  'aria.unpinTarget': 'Открепить: {kind} {label}, {workspace}',
  'aria.confirmUnpin': 'Подтвердить открепление: {kind} {label}, {workspace}',
  'aria.cancelUnpin': 'Отменить открепление: {kind} {label}, {workspace}',
  'aria.expandSection': 'Развернуть «{section}»',
  'aria.collapseSection': 'Свернуть «{section}»',
  'aria.retryAction': 'Повторить действие «{action}»',
  'aria.previousPage': 'Показать предыдущую страницу раздела «{section}»',
  'aria.nextPage': 'Показать следующую страницу раздела «{section}»',
  'aria.dismissNotice': 'Скрыть уведомление',

  // Target kinds, badges & context formatting
  'kind.session': 'Сессия',
  'kind.terminal': 'Терминал',
  'badge.terminalOnly': 'Только терминал',
  'badge.alreadyPinned': 'Закреплено',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Доступно',
  'availability.unavailable': 'Недоступно',
  'availability.unverified': 'Не проверено',
  'agentState.working': 'В работе',
  'agentState.blocked': 'Заблокировано',
  'agentState.waiting': 'Ожидание',
  'agentState.done': 'Готово',

  // Empty states
  'empty.pinsTitle': 'Закреплений пока нет',
  'empty.pinsDescription': 'Закрепляйте активные сессии агентов или панели терминала из любого рабочего пространства, чтобы возвращаться к ним одним щелчком.',
  'empty.noWorkspaces': 'Сейчас нет доступных рабочих пространств.',
  'empty.noFocusedWorkspace': 'Сейчас ни одно рабочее пространство не в фокусе. Просмотрите все рабочие пространства ниже, чтобы закрепить цель.',
  'empty.noCandidates': 'В рабочем пространстве {workspace} не найдено активных сессий и панелей терминала.',
  'empty.allPinned': 'Все активные цели в рабочем пространстве {workspace} уже закреплены.',
  'empty.selectWorkspacePrompt': 'Выберите рабочее пространство, чтобы увидеть его активные сессии и панели терминала.',

  // Loading & pending states
  'loading.initial': 'Загрузка сохранённых закреплений…',
  'loading.refreshing': 'Обновление доступности…',
  'loading.workspaces': 'Загрузка рабочих пространств…',
  'loading.focused': 'Загрузка целей текущего рабочего пространства…',
  'loading.candidates': 'Загрузка активных целей: {workspace}…',
  'pending.pinning': 'Закрепление: {label}…',
  'pending.focusing': 'Переход: {label}…',
  'pending.unpinning': 'Удаление: {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca обрезала результат, поэтому показаны не все рабочие пространства. Обновите список, чтобы проверить ещё раз.',
  'notice.truncatedCandidates': 'Orca обрезала результат, поэтому для рабочего пространства {workspace} показаны не все цели. Доступны только проверенные цели.',
  'notice.truncatedPins': 'Orca обрезала список рабочих пространств или терминалов, поэтому непроверенные закрепления не удалось подтвердить.',
  'notice.sessionsUnsupported': 'Для поиска сессий по рабочим пространствам нужна более новая версия Orca. Проверенные панели терминала по-прежнему доступны.',
  'notice.focusUnsupported': 'В этой среде Orca переход к панелям терминала недоступен.',
  'notice.partialDiscovery': 'Удалось найти не все активные цели. Сохранённые закрепления остаются на месте; обновите список, чтобы проверить их ещё раз.',

  // Recovery & status notices
  'notice.pinAdded': 'Закреплено: {label}.',
  'notice.alreadyPinned': 'Уже закреплено: {label}.',
  'notice.pinRemoved': 'Откреплено: {label}.',
  'notice.pinReordered': 'Перемещено: {label}, позиция {position} из {total}.',
  'notice.reorderStale': 'Сохранённые закрепления изменились до завершения перестановки. Обновите список и повторите попытку.',
  'notice.pinsDeleted': 'Ненайденные закрепления удалены ({count}).',
  'notice.pruneStale': 'Сохранённые закрепления изменились после обновления, поэтому ничего не удалено. Обновите список, чтобы проверить ещё раз.',
  'notice.focusNotConfirmed': 'Orca не переключилась на цель {label}. Закрепление сохранено, поэтому можно повторить попытку.',
  'notice.unavailablePin': 'Цель сейчас недоступна, поэтому переход отключён. Обновите список, чтобы проверить ещё раз, или открепите её, чтобы удалить запись.',
  'notice.unverifiedPin': 'Цель не удалось проверить по последним результатам поиска. Переход отключён, пока обновление её не подтвердит. Её также можно открепить.',
  'notice.storageReadOnly': 'Не удалось проверить сохранённые данные закреплений. Изменения отключены до успешной перезагрузки.',
  'notice.safeUnpinGuidance': 'При откреплении удаляется только этот сохранённый ярлык: сама сессия или терминал не закрывается и не меняется.',
  'notice.operationFailed': 'Не удалось выполнить «{operation}»: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Назад',
  'pagination.next': 'Далее',
  'pagination.indicator': 'Страница {page} из {total}',
  'pagination.showingRange': 'Показано {start}–{end} из {total}',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'Не удалось обработать запрос: данные цели недействительны. Обновите список и повторите попытку.',
  'reason.not_saved': 'Этой цели больше нет среди сохранённых закреплений. Обновите список, чтобы увидеть текущие закрепления.',
  'reason.not_found': 'Эта цель больше не запущена. Обновите список, чтобы проверить ещё раз, или открепите её.',
  'reason.workspace_missing': 'Рабочее пространство этого закрепления сейчас недоступно в Orca. Снова откройте его и обновите список или открепите цель.',
  'reason.no_live_terminal': 'У этой сессии сейчас нет активной панели терминала, на которую можно перейти. Обновите список после её переподключения или открепите её.',
  'reason.ambiguous_target': 'Этому закреплению соответствует несколько активных целей. Orca не выполнила переход, чтобы не открыть не ту панель. Обновите список, чтобы проверить ещё раз, или открепите цель.',
  'reason.truncated_lookup': 'Orca вернула только часть списка рабочих пространств или терминалов, поэтому цель не удалось проверить. Обновите список, чтобы повторить попытку.',
  'reason.sessions_unsupported': 'Эта версия Orca не умеет показывать сессии агентов из другого рабочего пространства. Проверенные панели терминала по-прежнему можно закреплять и переходить к ним.',
  'reason.focus_unsupported': 'В этой среде Orca переход к панелям терминала не поддерживается.',
  'reason.focus_not_confirmed': 'Orca не подтвердила переключение на эту панель. Закрепление сохранено; попробуйте перейти ещё раз.',
  'reason.permission_denied': 'У Global Pins нет разрешения на это действие. Проверьте разрешения плагина в Orca и повторите попытку.',
  'reason.timeout': 'Orca слишком долго не отвечала. Повторите попытку.',
  'reason.rate_limited': 'В Orca отправлено слишком много запросов. Немного подождите и повторите попытку.',
  'reason.host_unavailable': 'Сейчас Orca не может связаться с целевым хостом. Обновите список, когда хост будет подключён.',
  'reason.corrupt_storage': 'Не удалось корректно прочитать сохранённые данные закреплений. Чтобы защитить данные, изменения отключены; перезагрузите данные, чтобы повторить попытку.',
  'reason.unsupported_version': 'Сохранённые данные закреплений созданы в более новой версии Global Pins. Изменения отключены, пока вы не обновите плагин или не перезагрузите данные.',
  'reason.size_limit_exceeded': 'Список закреплений достиг предельного размера хранилища Orca. Открепите что-нибудь, прежде чем добавлять новое.',
  'reason.cancelled': 'Действие отменено до завершения. Повторите попытку, если его всё ещё нужно выполнить.',
  'reason.action_failed': 'При выполнении действия произошла ошибка. Повторите попытку или обновите список.'
}
