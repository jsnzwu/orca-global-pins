import type { MessageCatalog } from './en'

/** Korean catalog. Names are followed by a noun such as 항목 so particles never depend on them. */
export const KO_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': '글로벌 고정',
  'panel.pinnedHeading': '고정됨({count})',
  'panel.pinnedHeadingEmpty': '고정됨',
  'panel.currentWorkspaceHeading': '현재 워크스페이스',
  'panel.addHeading': '고정 항목 추가',

  // Picker labels & placeholders
  'picker.workspaceLabel': '워크스페이스',
  'picker.workspacePlaceholder': '워크스페이스 선택',
  'picker.candidateLabel': '대상',
  'picker.candidatePlaceholder': '세션 또는 터미널 선택',

  // Primary & secondary actions
  'action.pin': '고정',
  'action.jump': '이동',
  'action.unpin': '고정 해제',
  'action.refresh': '새로고침',
  'action.retry': '다시 시도',
  'action.reload': '다시 불러오기',
  'action.dismiss': '닫기',
  'action.keepPins': '고정 항목 유지',
  'action.deletePins': '고정 항목 삭제',
  'action.cancelUnpin': '취소',
  'action.confirmUnpin': '고정 해제 확인',
  'action.reorder': '순서 변경',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': '고정한 대상을 찾을 수 없음({count})',
  'dialog.pruneBody': '새로고침했지만 저장된 다음 세션 또는 터미널을 Orca에서 찾을 수 없습니다. 삭제하면 저장된 고정 항목만 제거되며 Orca에서는 아무것도 닫히거나 변경되지 않습니다. 서버나 워크스페이스를 일시적으로만 사용할 수 없는 경우에는 항목을 유지하고 나중에 다시 새로고침하세요.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': '이 대상을 고정 해제할까요?',
  'dialog.unpinBody': '저장된 이 항목을 글로벌 고정에서 제거할까요? 고정을 해제하면 저장된 바로가기만 제거되며 원래 세션이나 터미널은 닫히거나 변경되지 않습니다.',

  // Accessible labels with target context
  'aria.refreshPins': '고정한 대상 새로고침',
  'aria.reloadPins': '저장된 고정 항목 다시 불러오기',
  'aria.selectWorkspace': '고정할 수 있는 대상을 찾아볼 워크스페이스 선택',
  'aria.selectCandidate': '{workspace}에서 고정할 활성 세션 또는 터미널 선택',
  'aria.pinSelected': '{workspace}의 {label} 고정',
  'aria.pinSelectedGeneric': '선택한 대상 고정',
  'aria.quickPinTarget': '{workspace}의 {kind} {label} 고정',
  'aria.jumpTarget': '{workspace}의 {kind} {label} 항목으로 이동',
  'aria.unpinTarget': '{workspace}의 {kind} {label} 고정 해제',
  'aria.confirmUnpin': '{workspace}의 {kind} {label} 고정 해제 확인',
  'aria.cancelUnpin': '{workspace}의 {kind} {label} 고정 해제 취소',
  'aria.expandSection': '“{section}” 섹션 펼치기',
  'aria.collapseSection': '“{section}” 섹션 접기',
  'aria.retryAction': '{action} 다시 시도',
  'aria.previousPage': '“{section}” 섹션 이전 페이지 보기',
  'aria.nextPage': '“{section}” 섹션 다음 페이지 보기',
  'aria.dismissNotice': '알림 닫기',

  // Target kinds, badges & context formatting
  'kind.session': '세션',
  'kind.terminal': '터미널',
  'badge.terminalOnly': '터미널만',
  'badge.alreadyPinned': '고정됨',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label}({id})',

  // Availability & agent activity states
  'availability.available': '사용 가능',
  'availability.unavailable': '사용할 수 없음',
  'availability.unverified': '확인되지 않음',
  'agentState.working': '작업 중',
  'agentState.blocked': '차단됨',
  'agentState.waiting': '대기 중',
  'agentState.done': '완료',

  // Empty states
  'empty.pinsTitle': '아직 고정 항목이 없습니다',
  'empty.pinsDescription': '어느 워크스페이스에서든 활성 에이전트 세션이나 터미널 창을 고정하면 클릭 한 번으로 돌아올 수 있습니다.',
  'empty.noWorkspaces': '현재 찾아볼 수 있는 워크스페이스가 없습니다.',
  'empty.noFocusedWorkspace': '현재 포커스된 워크스페이스가 없습니다. 아래에서 모든 워크스페이스를 찾아보고 대상을 고정하세요.',
  'empty.noCandidates': '{workspace}에서 활성 세션이나 터미널 창을 찾을 수 없습니다.',
  'empty.allPinned': '{workspace}의 모든 활성 대상이 이미 고정되어 있습니다.',
  'empty.selectWorkspacePrompt': '워크스페이스를 선택하면 활성 세션과 터미널 창이 표시됩니다.',

  // Loading & pending states
  'loading.initial': '저장된 고정 항목 불러오는 중…',
  'loading.refreshing': '사용 가능 여부 새로고침 중…',
  'loading.workspaces': '워크스페이스 불러오는 중…',
  'loading.focused': '현재 워크스페이스의 대상 불러오는 중…',
  'loading.candidates': '{workspace}의 활성 대상 불러오는 중…',
  'pending.pinning': '{label} 고정 중…',
  'pending.focusing': '{label} 항목으로 이동 중…',
  'pending.unpinning': '{label} 제거 중…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca가 결과를 잘라서 워크스페이스가 일부만 표시됩니다. 새로고침하여 다시 확인하세요.',
  'notice.truncatedCandidates': 'Orca가 결과를 잘라서 {workspace}의 대상이 일부만 표시됩니다. 확인된 대상만 선택할 수 있습니다.',
  'notice.truncatedPins': 'Orca가 워크스페이스 또는 터미널 목록을 잘라서 확인되지 않은 고정 항목의 상태를 확인할 수 없습니다.',
  'notice.sessionsUnsupported': '워크스페이스별 세션 검색에는 더 새로운 버전의 Orca가 필요합니다. 확인된 터미널 창은 계속 사용할 수 있습니다.',
  'notice.focusUnsupported': '이 Orca 환경에서는 터미널 창으로 이동할 수 없습니다.',
  'notice.partialDiscovery': '일부 활성 대상을 찾지 못했습니다. 저장된 고정 항목은 계속 표시되며, 새로고침하여 다시 확인할 수 있습니다.',

  // Recovery & status notices
  'notice.pinAdded': '{label} 항목을 고정했습니다.',
  'notice.alreadyPinned': '{label} 항목은 이미 고정되어 있습니다.',
  'notice.pinRemoved': '{label} 항목을 고정 해제했습니다.',
  'notice.pinReordered': '{label} 항목을 {total}개 중 {position}번째로 옮겼습니다.',
  'notice.reorderStale': '순서 변경이 끝나기 전에 저장된 고정 항목이 변경되었습니다. 새로고침한 후 다시 시도하세요.',
  'notice.pinsDeleted': '찾을 수 없는 고정 항목을 삭제했습니다({count}).',
  'notice.pruneStale': '새로고침한 후 저장된 고정 항목이 변경되어 아무것도 삭제하지 않았습니다. 새로고침하여 다시 확인하세요.',
  'notice.focusNotConfirmed': 'Orca가 {label} 항목으로 전환하지 않았습니다. 고정 항목은 그대로 저장되어 있으므로 다시 시도할 수 있습니다.',
  'notice.unavailablePin': '현재 이 대상을 사용할 수 없어 이동할 수 없습니다. 새로고침하여 다시 확인하거나 고정을 해제하여 기록을 제거하세요.',
  'notice.unverifiedPin': '최신 검색 결과에서 이 대상을 확인할 수 없습니다. 새로고침으로 확인될 때까지 이동할 수 없습니다. 원하면 고정을 해제할 수 있습니다.',
  'notice.storageReadOnly': '저장된 고정 항목 데이터를 검증할 수 없습니다. 다시 불러오기에 성공할 때까지 편집할 수 없습니다.',
  'notice.safeUnpinGuidance': '고정을 해제하면 저장된 이 바로가기만 제거되며 원래 세션이나 터미널은 닫히거나 변경되지 않습니다.',
  'notice.operationFailed': '{operation} 실패: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': '이전',
  'pagination.next': '다음',
  'pagination.indicator': '{page}/{total}페이지',
  'pagination.showingRange': '{total}개 중 {start}–{end} 표시',

  // Stable PinReasonCode explanations
  'reason.invalid_params': '대상 정보가 올바르지 않아 요청을 처리할 수 없습니다. 목록을 새로고침한 후 다시 시도하세요.',
  'reason.not_saved': '이 대상은 더 이상 저장된 고정 항목에 없습니다. 목록을 새로고침하여 현재 고정 항목을 확인하세요.',
  'reason.not_found': '이 대상은 더 이상 실행되고 있지 않습니다. 새로고침하여 다시 확인하거나 고정을 해제하세요.',
  'reason.workspace_missing': '이 고정 항목의 워크스페이스를 현재 Orca에서 사용할 수 없습니다. 워크스페이스를 다시 열고 새로고침하거나 고정을 해제하세요.',
  'reason.no_live_terminal': '이 세션에는 현재 포커스할 수 있는 활성 터미널 창이 없습니다. 다시 연결된 후 새로고침하거나 고정을 해제하세요.',
  'reason.ambiguous_target': '이 고정 항목과 일치하는 활성 대상이 여러 개여서, 잘못된 창으로 전환되지 않도록 Orca가 이동하지 않았습니다. 새로고침하여 다시 확인하거나 고정을 해제하세요.',
  'reason.truncated_lookup': 'Orca가 워크스페이스 또는 터미널 목록의 일부만 반환하여 이 대상을 확인할 수 없습니다. 새로고침하여 다시 시도하세요.',
  'reason.sessions_unsupported': '이 버전의 Orca는 다른 워크스페이스의 에이전트 세션 목록을 지원하지 않습니다. 확인된 터미널 창은 계속 고정할 수 있고 해당 창으로 이동할 수도 있습니다.',
  'reason.focus_unsupported': '이 Orca 환경에서는 터미널 창으로 이동하는 기능을 지원하지 않습니다.',
  'reason.focus_not_confirmed': 'Orca에서 이 창으로 전환되었는지 확인하지 못했습니다. 고정 항목은 유지되었으니 다시 이동해 보세요.',
  'reason.permission_denied': 'Global Pins에 이 작업을 완료할 권한이 없습니다. Orca에서 플러그인 권한을 확인한 후 다시 시도하세요.',
  'reason.timeout': 'Orca의 응답이 너무 오래 걸렸습니다. 다시 시도하세요.',
  'reason.rate_limited': 'Orca에 요청을 너무 많이 보냈습니다. 잠시 후 다시 시도하세요.',
  'reason.host_unavailable': '현재 Orca가 대상 호스트에 연결할 수 없습니다. 호스트가 연결되면 새로고침하세요.',
  'reason.corrupt_storage': '저장된 고정 항목 데이터를 제대로 읽을 수 없습니다. 데이터를 보호하기 위해 편집을 사용할 수 없습니다. 다시 불러와 읽기를 다시 시도하세요.',
  'reason.unsupported_version': '저장된 고정 항목 데이터는 더 새로운 버전의 Global Pins에서 만들어졌습니다. 플러그인을 업데이트하거나 데이터를 다시 불러올 때까지 편집할 수 없습니다.',
  'reason.size_limit_exceeded': '고정 목록이 Orca의 저장 공간 한도에 도달했습니다. 새 항목을 추가하기 전에 기존 항목을 고정 해제하세요.',
  'reason.cancelled': '작업이 완료되기 전에 취소되었습니다. 계속 실행하려면 다시 시도하세요.',
  'reason.action_failed': '이 작업을 완료하는 중에 문제가 발생했습니다. 다시 시도하거나 목록을 새로고침하세요.'
}
