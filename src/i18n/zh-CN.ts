import type { MessageCatalog } from './en'

/** Simplified Chinese catalog. */
export const ZH_CN_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': '全局置顶',
  'panel.pinnedHeading': '已固定（{count}）',
  'panel.pinnedHeadingEmpty': '已固定',
  'panel.currentWorkspaceHeading': '当前工作区',
  'panel.addHeading': '添加固定项',

  // Picker labels & placeholders
  'picker.workspaceLabel': '工作区',
  'picker.workspacePlaceholder': '选择工作区',
  'picker.candidateLabel': '目标',
  'picker.candidatePlaceholder': '选择会话或终端',

  // Primary & secondary actions
  'action.pin': '固定',
  'action.jump': '跳转',
  'action.unpin': '取消固定',
  'action.refresh': '刷新',
  'action.retry': '重试',
  'action.reload': '重新加载',
  'action.dismiss': '关闭',
  'action.keepPins': '保留固定项',
  'action.deletePins': '删除固定项',
  'action.cancelUnpin': '取消',
  'action.confirmUnpin': '确认取消固定',
  'action.reorder': '调整顺序',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': '未找到已固定的目标（{count}）',
  'dialog.pruneBody':
    '刷新时未能在 Orca 中找到这些已保存的会话或终端。删除只会移除已保存的固定项，不会关闭或修改 Orca 中的任何内容。如果只是服务器或工作区暂时不可用，可以保留它们，稍后再刷新。',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': '取消固定此目标？',
  'dialog.unpinBody':
    '要从全局置顶中移除此已保存的固定项吗？取消固定仅移除快捷记录，不会关闭或修改底层的会话或终端。',

  // Accessible labels with target context
  'aria.refreshPins': '刷新已固定目标',
  'aria.reloadPins': '重新加载已保存的固定项',
  'aria.selectWorkspace': '选择工作区以浏览可固定目标',
  'aria.selectCandidate': '从 {workspace} 选择要固定的活跃会话或终端',
  'aria.pinSelected': '固定来自 {workspace} 的 {label}',
  'aria.pinSelectedGeneric': '固定所选目标',
  'aria.quickPinTarget': '固定来自 {workspace} 的{kind} {label}',
  'aria.jumpTarget': '跳转到 {workspace} 中的{kind} {label}',
  'aria.unpinTarget': '取消固定来自 {workspace} 的{kind} {label}',
  'aria.confirmUnpin': '确认取消固定来自 {workspace} 的{kind} {label}',
  'aria.cancelUnpin': '取消移除 {workspace} 中的{kind} {label}',
  'aria.expandSection': '展开{section}',
  'aria.collapseSection': '折叠{section}',
  'aria.retryAction': '重试{action}',
  'aria.previousPage': '查看{section}的上一页',
  'aria.nextPage': '查看{section}的下一页',
  'aria.dismissNotice': '关闭提示',

  // Target kinds, badges & context formatting
  'kind.session': '会话',
  'kind.terminal': '终端',
  'badge.terminalOnly': '仅终端',
  'badge.alreadyPinned': '已固定',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label}（{id}）',

  // Availability & agent activity states
  'availability.available': '可用',
  'availability.unavailable': '不可用',
  'availability.unverified': '未验证',
  'agentState.working': '运行中',
  'agentState.blocked': '已阻塞',
  'agentState.waiting': '等待中',
  'agentState.done': '已完成',

  // Empty states
  'empty.pinsTitle': '暂无固定项',
  'empty.pinsDescription': '固定任意工作区中的活跃代理会话或终端窗格，即可一键返回。',
  'empty.noWorkspaces': '当前没有可浏览的工作区。',
  'empty.noFocusedWorkspace': '当前没有聚焦的工作区。可在下方浏览所有工作区并固定目标。',
  'empty.noCandidates': '在 {workspace} 中未找到活跃会话或终端窗格。',
  'empty.allPinned': '{workspace} 中的所有活跃目标均已固定。',
  'empty.selectWorkspacePrompt': '选择一个工作区以查看其中的活跃会话和终端窗格。',

  // Loading & pending states
  'loading.initial': '正在加载已保存的固定项…',
  'loading.refreshing': '正在刷新可用状态…',
  'loading.workspaces': '正在加载工作区…',
  'loading.focused': '正在加载当前工作区的活跃目标…',
  'loading.candidates': '正在加载 {workspace} 的活跃目标…',
  'pending.pinning': '正在固定 {label}…',
  'pending.focusing': '正在跳转到 {label}…',
  'pending.unpinning': '正在取消固定 {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': '由于 Orca 截断了结果，当前仅显示部分工作区列表。请刷新重试。',
  'notice.truncatedCandidates':
    '由于 Orca 截断了结果，当前仅显示 {workspace} 的部分目标列表，仅提供已验证目标。',
  'notice.truncatedPins':
    'Orca 截断了部分工作区或终端结果，因此未验证的固定项暂时无法确认状态。',
  'notice.sessionsUnsupported':
    '按工作区发现会话需要更新版本的 Orca。已验证的终端窗格仍可正常使用。',
  'notice.focusUnsupported': '当前 Orca 环境无法跳转到终端窗格。',
  'notice.partialDiscovery':
    '活跃目标发现不完整。已保存的固定项仍可见，可刷新以重新检查。',

  // Recovery & status notices
  'notice.pinAdded': '已固定 {label}。',
  'notice.alreadyPinned': '{label} 已在固定列表中。',
  'notice.pinRemoved': '已取消固定 {label}。',
  'notice.pinReordered': '已将 {label} 移动到第 {position} / {total} 位。',
  'notice.reorderStale': '调整顺序完成前已保存的固定项发生了变化。请刷新后重试。',
  'notice.pinsDeleted': '已删除未找到的固定项（{count}）。',
  'notice.pruneStale': '刷新后已保存的固定项发生了变化，因此未删除任何内容。请刷新后重新检查。',
  'notice.focusNotConfirmed': 'Orca 未切换到 {label}。该固定项已保留，可再次尝试跳转。',
  'notice.unavailablePin':
    '该目标当前不可用，已禁用跳转；可刷新重新检查，或取消固定以移除记录。',
  'notice.unverifiedPin':
    '无法根据最新发现结果验证该目标。刷新确认前已禁用跳转，也可直接取消固定。',
  'notice.storageReadOnly':
    '无法验证已保存的固定项数据。在成功重新加载前，已禁用所有编辑操作。',
  'notice.safeUnpinGuidance':
    '取消固定仅移除此快捷记录，不会关闭或修改底层的会话或终端。',
  'notice.operationFailed': '{operation}失败：{reason}',

  // Pagination & long-list navigation
  'pagination.previous': '上一页',
  'pagination.next': '下一页',
  'pagination.indicator': '第 {page} / {total} 页',
  'pagination.showingRange': '显示第 {start}–{end} 项，共 {total} 项',

  // Stable PinReasonCode explanations
  'reason.invalid_params': '目标信息无效，无法处理该请求。请刷新列表后重试。',
  'reason.not_saved': '该目标已不在已固定的列表中。请刷新列表以查看当前固定项。',
  'reason.not_found': '该目标当前未在运行。可刷新以重新检查状态，或取消固定。',
  'reason.workspace_missing':
    '此固定项所属的工作区当前在 Orca 中不可用。请重新打开该工作区后刷新，或取消固定。',
  'reason.no_live_terminal':
    '该会话当前没有可聚焦的活跃终端窗格。请在会话重新连接后刷新，或取消固定。',
  'reason.ambiguous_target':
    '检测到多个匹配的活跃目标，为避免跳转到错误窗格，Orca 未执行切换。请刷新重新检查，或取消固定。',
  'reason.truncated_lookup':
    'Orca 仅返回了部分工作区或终端列表，因此无法验证该目标。请刷新重试。',
  'reason.sessions_unsupported':
    '当前 Orca 版本不支持按工作区发现代理会话。仍可固定并跳转到已验证的终端窗格。',
  'reason.focus_unsupported': '当前 Orca 环境不支持跳转到终端窗格。',
  'reason.focus_not_confirmed': 'Orca 未确认已切换到该窗格。已保留此固定项，请重试跳转。',
  'reason.permission_denied':
    'Global Pins 没有执行此操作的权限。请在 Orca 中检查插件权限后重试。',
  'reason.timeout': 'Orca 响应超时，请重试该操作。',
  'reason.rate_limited': '向 Orca 发送的请求过于频繁，请稍后再试。',
  'reason.host_unavailable': 'Orca 暂时无法连接到目标主机。请在主机恢复连接后刷新。',
  'reason.corrupt_storage':
    '无法正常读取已保存的固定项数据。为保护数据，编辑已暂时禁用，请重新加载重试。',
  'reason.unsupported_version':
    '已保存的固定项数据由更新版本的 Global Pins 创建。在更新插件或重新加载前，编辑已禁用。',
  'reason.size_limit_exceeded':
    '固定列表已达到 Orca 的存储大小上限。请先取消固定部分项目，再添加新项。',
  'reason.cancelled': '该操作在完成前已取消。如仍需执行，请重试。',
  'reason.action_failed': '执行此操作时发生错误。请重试或刷新列表。'
}
