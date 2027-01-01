import type { MessageCatalog } from './en'

/** Japanese catalog. */
export const JA_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'グローバルピン',
  'panel.pinnedHeading': 'ピン留め済み（{count}）',
  'panel.pinnedHeadingEmpty': 'ピン留め済み',
  'panel.currentWorkspaceHeading': '現在のワークスペース',
  'panel.addHeading': 'ピンを追加',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'ワークスペース',
  'picker.workspacePlaceholder': 'ワークスペースを選択',
  'picker.candidateLabel': '対象',
  'picker.candidatePlaceholder': 'セッションまたはターミナルを選択',

  // Primary & secondary actions
  'action.pin': 'ピン留め',
  'action.jump': 'ジャンプ',
  'action.unpin': 'ピン留め解除',
  'action.refresh': '更新',
  'action.retry': '再試行',
  'action.reload': 'リロード',
  'action.dismiss': '閉じる',
  'action.keepPins': 'ピンを残す',
  'action.deletePins': 'ピンを削除',
  'action.cancelUnpin': 'キャンセル',
  'action.confirmUnpin': 'ピン留めを解除する',
  'action.reorder': '並べ替え',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'ピン留めした対象が見つかりません（{count}）',
  'dialog.pruneBody': '更新しましたが、保存済みのこれらのセッションまたはターミナルは Orca で見つかりませんでした。削除しても保存済みのピンが消えるだけで、Orca 側では何も閉じられたり変更されたりしません。サーバーやワークスペースが一時的に利用できないだけの場合は、ピンを残して後でもう一度更新してください。',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'この対象のピン留めを解除しますか？',
  'dialog.unpinBody': 'この保存済みのピンをグローバルピンから削除しますか？ピン留めを解除しても保存済みのショートカットが消えるだけで、元のセッションやターミナルは閉じられたり変更されたりしません。',

  // Accessible labels with target context
  'aria.refreshPins': 'ピン留めした対象を更新',
  'aria.reloadPins': '保存済みのピンをリロード',
  'aria.selectWorkspace': 'ワークスペースを選択して、ピン留めできる対象を表示',
  'aria.selectCandidate': '{workspace} からピン留めする稼働中のセッションまたはターミナルを選択',
  'aria.pinSelected': '{workspace} の {label} をピン留め',
  'aria.pinSelectedGeneric': '選択した対象をピン留め',
  'aria.quickPinTarget': '{workspace} の{kind} {label} をピン留め',
  'aria.jumpTarget': '{workspace} の{kind} {label} にジャンプ',
  'aria.unpinTarget': '{workspace} の{kind} {label} のピン留めを解除',
  'aria.confirmUnpin': '{workspace} の{kind} {label} のピン留め解除を確定',
  'aria.cancelUnpin': '{workspace} の{kind} {label} のピン留め解除をキャンセル',
  'aria.expandSection': '「{section}」を展開',
  'aria.collapseSection': '「{section}」を折りたたむ',
  'aria.retryAction': '「{action}」を再試行',
  'aria.previousPage': '「{section}」の前のページを表示',
  'aria.nextPage': '「{section}」の次のページを表示',
  'aria.dismissNotice': '通知を閉じる',

  // Target kinds, badges & context formatting
  'kind.session': 'セッション',
  'kind.terminal': 'ターミナル',
  'badge.terminalOnly': 'ターミナルのみ',
  'badge.alreadyPinned': 'ピン留め済み',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label}（{id}）',

  // Availability & agent activity states
  'availability.available': '利用可能',
  'availability.unavailable': '利用不可',
  'availability.unverified': '未確認',
  'agentState.working': '作業中',
  'agentState.blocked': 'ブロック中',
  'agentState.waiting': '待機中',
  'agentState.done': '完了',

  // Empty states
  'empty.pinsTitle': 'ピンはまだありません',
  'empty.pinsDescription': 'どのワークスペースでも、稼働中の Agent セッションやターミナルペインをピン留めすれば、ワンクリックで戻れます。',
  'empty.noWorkspaces': '現在表示できるワークスペースはありません。',
  'empty.noFocusedWorkspace': '現在フォーカスされているワークスペースはありません。下ですべてのワークスペースを参照して、対象をピン留めしてください。',
  'empty.noCandidates': '{workspace} に稼働中のセッションやターミナルペインは見つかりませんでした。',
  'empty.allPinned': '{workspace} の稼働中の対象はすべてピン留め済みです。',
  'empty.selectWorkspacePrompt': 'ワークスペースを選択すると、稼働中のセッションとターミナルペインが表示されます。',

  // Loading & pending states
  'loading.initial': '保存済みのピンを読み込み中…',
  'loading.refreshing': '利用状況を更新中…',
  'loading.workspaces': 'ワークスペースを読み込み中…',
  'loading.focused': '現在のワークスペースの対象を読み込み中…',
  'loading.candidates': '{workspace} の稼働中の対象を読み込み中…',
  'pending.pinning': '{label} をピン留め中…',
  'pending.focusing': '{label} にジャンプ中…',
  'pending.unpinning': '{label} を削除中…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca が結果を途中で切り詰めたため、ワークスペースの一部だけを表示しています。更新してもう一度確認してください。',
  'notice.truncatedCandidates': 'Orca が結果を途中で切り詰めたため、{workspace} の対象の一部だけを表示しています。選択できるのは確認済みの対象のみです。',
  'notice.truncatedPins': 'Orca がワークスペースまたはターミナルのリストを切り詰めたため、未確認のピンを確認できませんでした。',
  'notice.sessionsUnsupported': 'ワークスペース別のセッション検出には、新しいバージョンの Orca が必要です。確認済みのターミナルペインは引き続き利用できます。',
  'notice.focusUnsupported': 'この Orca 環境では、ターミナルペインへのジャンプを利用できません。',
  'notice.partialDiscovery': '稼働中の対象をすべては検出できませんでした。保存済みのピンは引き続き表示されます。更新すると再確認できます。',

  // Recovery & status notices
  'notice.pinAdded': '{label} をピン留めしました。',
  'notice.alreadyPinned': '{label} はすでにピン留めされています。',
  'notice.pinRemoved': '{label} のピン留めを解除しました。',
  'notice.pinReordered': '{label} を {total} 件中 {position} 番目に移動しました。',
  'notice.reorderStale': '並べ替えが完了する前に保存済みのピンが変更されました。更新してもう一度お試しください。',
  'notice.pinsDeleted': '見つからなかったピンを削除しました（{count}）。',
  'notice.pruneStale': '更新後に保存済みのピンが変更されたため、何も削除しませんでした。更新してもう一度確認してください。',
  'notice.focusNotConfirmed': 'Orca は {label} に切り替わりませんでした。ピンは保存されたままなので、もう一度お試しください。',
  'notice.unavailablePin': 'この対象は現在利用できないため、ジャンプできません。更新して再確認するか、ピン留めを解除して記録を削除してください。',
  'notice.unverifiedPin': '最新の検出結果ではこの対象を確認できませんでした。更新で確認できるまでジャンプできません。ピン留めを解除することもできます。',
  'notice.storageReadOnly': '保存済みのピンのデータを検証できませんでした。リロードに成功するまで編集できません。',
  'notice.safeUnpinGuidance': 'ピン留めを解除しても、この保存済みのショートカットが消えるだけです。元のセッションやターミナルは閉じられたり変更されたりしません。',
  'notice.operationFailed': '「{operation}」に失敗しました: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': '前へ',
  'pagination.next': '次へ',
  'pagination.indicator': '{page} / {total} ページ',
  'pagination.showingRange': '{total} 件中 {start}–{end} 件を表示',

  // Stable PinReasonCode explanations
  'reason.invalid_params': '対象の情報が無効なため、このリクエストを処理できませんでした。リストを更新して、もう一度お試しください。',
  'reason.not_saved': 'この対象は保存済みのピンにもうありません。リストを更新して、現在のピンを確認してください。',
  'reason.not_found': 'この対象はもう実行されていません。更新して再確認するか、ピン留めを解除してください。',
  'reason.workspace_missing': 'このピンのワークスペースは、現在 Orca で利用できません。ワークスペースを開き直して更新するか、ピン留めを解除してください。',
  'reason.no_live_terminal': 'このセッションには現在、フォーカスできる稼働中のターミナルペインがありません。再接続後に更新するか、ピン留めを解除してください。',
  'reason.ambiguous_target': 'このピンに一致する稼働中の対象が複数あるため、誤ったペインに切り替わらないよう、Orca はジャンプしませんでした。更新して再確認するか、ピン留めを解除してください。',
  'reason.truncated_lookup': 'Orca がワークスペースまたはターミナルのリストの一部しか返さなかったため、この対象を確認できませんでした。更新してもう一度お試しください。',
  'reason.sessions_unsupported': 'このバージョンの Orca では、別のワークスペースの Agent セッションを一覧表示できません。確認済みのターミナルペインは引き続きピン留めやジャンプができます。',
  'reason.focus_unsupported': 'この Orca 環境では、ターミナルペインへのジャンプはサポートされていません。',
  'reason.focus_not_confirmed': 'このペインへの切り替えを Orca で確認できませんでした。ピンは残っています。もう一度ジャンプしてください。',
  'reason.permission_denied': 'Global Pins にはこの操作を実行する権限がありません。Orca でプラグインの権限を確認して、もう一度お試しください。',
  'reason.timeout': 'Orca の応答に時間がかかりすぎました。もう一度お試しください。',
  'reason.rate_limited': 'Orca へのリクエストが多すぎます。しばらく待ってから、もう一度お試しください。',
  'reason.host_unavailable': 'Orca は現在、対象のホストに接続できません。ホストが接続されたら更新してください。',
  'reason.corrupt_storage': '保存済みのピンのデータを正しく読み取れませんでした。データを保護するため編集は無効です。リロードしてもう一度読み取ってください。',
  'reason.unsupported_version': '保存済みのピンのデータは、新しいバージョンの Global Pins で作成されています。プラグインを更新するか、データをリロードするまで編集できません。',
  'reason.size_limit_exceeded': 'ピンのリストが Orca の保存容量の上限に達しました。新しく追加する前に、既存の項目のピン留めを解除してください。',
  'reason.cancelled': '操作は完了前にキャンセルされました。実行する場合は、もう一度お試しください。',
  'reason.action_failed': 'この操作の実行中に問題が発生しました。もう一度試すか、リストを更新してください。'
}
