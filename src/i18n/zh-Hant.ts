import type { MessageCatalog } from './en'

/** Traditional Chinese (Taiwan) catalog. */
export const ZH_HANT_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': '全域置頂',
  'panel.pinnedHeading': '已固定（{count}）',
  'panel.pinnedHeadingEmpty': '已固定',
  'panel.currentWorkspaceHeading': '目前工作區',
  'panel.addHeading': '新增固定項目',

  // Picker labels & placeholders
  'picker.workspaceLabel': '工作區',
  'picker.workspacePlaceholder': '選擇工作區',
  'picker.candidateLabel': '目標',
  'picker.candidatePlaceholder': '選擇工作階段或終端機',

  // Primary & secondary actions
  'action.pin': '固定',
  'action.jump': '跳轉',
  'action.unpin': '取消固定',
  'action.refresh': '重新整理',
  'action.retry': '重試',
  'action.reload': '重新載入',
  'action.dismiss': '關閉',
  'action.keepPins': '保留固定項目',
  'action.deletePins': '刪除固定項目',
  'action.cancelUnpin': '取消',
  'action.confirmUnpin': '確認取消固定',
  'action.reorder': '調整順序',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': '找不到已固定的目標（{count}）',
  'dialog.pruneBody': '重新整理時，在 Orca 中找不到這些已儲存的工作階段或終端機。刪除只會移除已儲存的固定項目，不會關閉或變更 Orca 中的任何內容。如果只是伺服器或工作區暫時無法使用，可以先保留，稍後再重新整理。',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': '要取消固定此目標嗎？',
  'dialog.unpinBody': '要從全域置頂中移除這個已儲存的固定項目嗎？取消固定只會移除已儲存的捷徑，不會關閉或變更原本的工作階段或終端機。',

  // Accessible labels with target context
  'aria.refreshPins': '重新整理已固定的目標',
  'aria.reloadPins': '重新載入已儲存的固定項目',
  'aria.selectWorkspace': '選擇工作區以瀏覽可固定的目標',
  'aria.selectCandidate': '從 {workspace} 選擇要固定的使用中工作階段或終端機',
  'aria.pinSelected': '固定 {workspace} 中的 {label}',
  'aria.pinSelectedGeneric': '固定選取的目標',
  'aria.quickPinTarget': '固定 {workspace} 中的{kind} {label}',
  'aria.jumpTarget': '跳轉至 {workspace} 中的{kind} {label}',
  'aria.unpinTarget': '取消固定 {workspace} 中的{kind} {label}',
  'aria.confirmUnpin': '確認取消固定 {workspace} 中的{kind} {label}',
  'aria.cancelUnpin': '取消，保留 {workspace} 中{kind} {label} 的固定',
  'aria.expandSection': '展開「{section}」',
  'aria.collapseSection': '收合「{section}」',
  'aria.retryAction': '重試「{action}」',
  'aria.previousPage': '顯示「{section}」的上一頁',
  'aria.nextPage': '顯示「{section}」的下一頁',
  'aria.dismissNotice': '關閉通知',

  // Target kinds, badges & context formatting
  'kind.session': '工作階段',
  'kind.terminal': '終端機',
  'badge.terminalOnly': '僅終端機',
  'badge.alreadyPinned': '已固定',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label}（{id}）',

  // Availability & agent activity states
  'availability.available': '可用',
  'availability.unavailable': '無法使用',
  'availability.unverified': '未驗證',
  'agentState.working': '執行中',
  'agentState.blocked': '受阻',
  'agentState.waiting': '等待中',
  'agentState.done': '已完成',

  // Empty states
  'empty.pinsTitle': '尚無固定項目',
  'empty.pinsDescription': '固定任何工作區中使用中的代理程式工作階段或終端機窗格，一鍵即可返回。',
  'empty.noWorkspaces': '目前沒有可瀏覽的工作區。',
  'empty.noFocusedWorkspace': '目前沒有聚焦的工作區。請在下方瀏覽所有工作區來固定目標。',
  'empty.noCandidates': '在 {workspace} 中找不到使用中的工作階段或終端機窗格。',
  'empty.allPinned': '{workspace} 中所有使用中的目標都已固定。',
  'empty.selectWorkspacePrompt': '選擇工作區以檢視其中使用中的工作階段和終端機窗格。',

  // Loading & pending states
  'loading.initial': '正在載入已儲存的固定項目…',
  'loading.refreshing': '正在重新整理可用狀態…',
  'loading.workspaces': '正在載入工作區…',
  'loading.focused': '正在載入目前工作區的目標…',
  'loading.candidates': '正在載入 {workspace} 中使用中的目標…',
  'pending.pinning': '正在固定 {label}…',
  'pending.focusing': '正在跳轉至 {label}…',
  'pending.unpinning': '正在移除 {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca 截斷了結果，因此僅顯示部分工作區。請重新整理以再次檢查。',
  'notice.truncatedCandidates': 'Orca 截斷了結果，因此僅顯示 {workspace} 的部分目標，且只提供已驗證的目標。',
  'notice.truncatedPins': 'Orca 截斷了工作區或終端機清單，因此無法確認未驗證的固定項目。',
  'notice.sessionsUnsupported': '依工作區尋找工作階段需要較新版本的 Orca。已驗證的終端機窗格仍可使用。',
  'notice.focusUnsupported': '目前的 Orca 環境無法跳轉至終端機窗格。',
  'notice.partialDiscovery': '未能完整找出使用中的目標。已儲存的固定項目仍會顯示，你可以重新整理以再次檢查。',

  // Recovery & status notices
  'notice.pinAdded': '已固定 {label}。',
  'notice.alreadyPinned': '{label} 先前已固定。',
  'notice.pinRemoved': '已取消固定 {label}。',
  'notice.pinReordered': '已將 {label} 移至第 {position} 位，共 {total} 項。',
  'notice.reorderStale': '在順序調整完成前，已儲存的固定項目有所變更。請重新整理後再試一次。',
  'notice.pinsDeleted': '已刪除找不到的固定項目（{count}）。',
  'notice.pruneStale': '重新整理後，已儲存的固定項目有所變更，因此未刪除任何內容。請重新整理以再次檢查。',
  'notice.focusNotConfirmed': 'Orca 未切換至 {label}。固定項目仍已儲存，你可以再試一次。',
  'notice.unavailablePin': '此目標目前無法使用，已停用跳轉。請重新整理以再次檢查，或取消固定以移除記錄。',
  'notice.unverifiedPin': '無法從最新的搜尋結果驗證此目標。在重新整理並確認前無法跳轉，你也可以取消固定。',
  'notice.storageReadOnly': '無法驗證已儲存的固定項目資料。在成功重新載入前無法編輯。',
  'notice.safeUnpinGuidance': '取消固定只會移除這個已儲存的捷徑，不會關閉或變更原本的工作階段或終端機。',
  'notice.operationFailed': '「{operation}」失敗：{reason}',

  // Pagination & long-list navigation
  'pagination.previous': '上一頁',
  'pagination.next': '下一頁',
  'pagination.indicator': '第 {page} 頁，共 {total} 頁',
  'pagination.showingRange': '顯示第 {start}–{end} 項，共 {total} 項',

  // Stable PinReasonCode explanations
  'reason.invalid_params': '目標資訊無效，因此無法處理此要求。請重新整理清單後再試一次。',
  'reason.not_saved': '此目標已不在你儲存的固定項目中。請重新整理清單以檢視目前的固定項目。',
  'reason.not_found': '此目標已不再執行。請重新整理以再次檢查，或取消固定。',
  'reason.workspace_missing': '此固定項目的工作區目前在 Orca 中無法使用。請重新開啟工作區並重新整理，或取消固定。',
  'reason.no_live_terminal': '此工作階段目前沒有可聚焦的使用中終端機窗格。請在重新連線後重新整理，或取消固定。',
  'reason.ambiguous_target': '有多個使用中的目標符合此固定項目，為避免切換到錯誤的窗格，Orca 未執行跳轉。請重新整理以再次檢查，或取消固定。',
  'reason.truncated_lookup': 'Orca 僅傳回部分工作區或終端機清單，因此無法驗證此目標。請重新整理後再試一次。',
  'reason.sessions_unsupported': '此版本的 Orca 不支援列出其他工作區的代理程式工作階段。你仍可固定並跳轉至已驗證的終端機窗格。',
  'reason.focus_unsupported': '目前的 Orca 環境不支援跳轉至終端機窗格。',
  'reason.focus_not_confirmed': 'Orca 未確認已切換至此窗格。固定項目已保留，請再次嘗試跳轉。',
  'reason.permission_denied': 'Global Pins 沒有執行此操作的權限。請在 Orca 中檢查外掛權限後再試一次。',
  'reason.timeout': 'Orca 回應逾時。請再試一次。',
  'reason.rate_limited': '傳送至 Orca 的要求過多。請稍候片刻再試一次。',
  'reason.host_unavailable': 'Orca 目前無法連線至目標主機。請在主機連線後重新整理。',
  'reason.corrupt_storage': '無法正常讀取已儲存的固定項目資料。為保護資料，已停用編輯；請重新載入以再次讀取。',
  'reason.unsupported_version': '已儲存的固定項目資料是由較新版本的 Global Pins 建立。在更新外掛或重新載入資料前無法編輯。',
  'reason.size_limit_exceeded': '固定清單已達 Orca 的儲存空間上限。請先取消固定現有項目，再新增其他項目。',
  'reason.cancelled': '此操作在完成前已取消。如果仍要執行，請再試一次。',
  'reason.action_failed': '執行此操作時發生錯誤。請再試一次或重新整理清單。'
}
