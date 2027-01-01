/** English catalog: the source of message keys, placeholders and fallback text. */
export const EN_MESSAGES = {
  // Panel headings & sections
  'panel.title': 'Global Pins',
  'panel.pinnedHeading': 'Pinned ({count})',
  'panel.pinnedHeadingEmpty': 'Pinned',
  'panel.currentWorkspaceHeading': 'Current workspace',
  'panel.addHeading': 'Add a pin',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Workspace',
  'picker.workspacePlaceholder': 'Select a workspace',
  'picker.candidateLabel': 'Target',
  'picker.candidatePlaceholder': 'Select a session or terminal',

  // Primary & secondary actions
  'action.pin': 'Pin',
  'action.jump': 'Jump',
  'action.unpin': 'Unpin',
  'action.refresh': 'Refresh',
  'action.retry': 'Retry',
  'action.reload': 'Reload',
  'action.dismiss': 'Dismiss',
  'action.keepPins': 'Keep pins',
  'action.deletePins': 'Delete pins',
  'action.cancelUnpin': 'Cancel',
  'action.confirmUnpin': 'Confirm Unpin',
  'action.reorder': 'Reorder',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Pinned targets not found ({count})',
  'dialog.pruneBody':
    'Refresh could not find these saved sessions or terminals in Orca. Deleting removes only the saved pins and never closes or changes anything in Orca. If a server or workspace is only temporarily unavailable, keep them and refresh again later.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Unpin this target?',
  'dialog.unpinBody':
    'Remove this saved pin from Global Pins? Unpinning removes only the saved shortcut and never closes or changes the underlying session or terminal.',

  // Accessible labels with target context
  'aria.refreshPins': 'Refresh pinned targets',
  'aria.reloadPins': 'Reload saved pins',
  'aria.selectWorkspace': 'Choose a workspace to browse pinnable targets',
  'aria.selectCandidate': 'Choose a live session or terminal to pin from {workspace}',
  'aria.pinSelected': 'Pin {label} from {workspace}',
  'aria.pinSelectedGeneric': 'Pin selected target',
  'aria.quickPinTarget': 'Pin {kind} {label} from {workspace}',
  'aria.jumpTarget': 'Jump to {kind} {label} in {workspace}',
  'aria.unpinTarget': 'Unpin {kind} {label} from {workspace}',
  'aria.confirmUnpin': 'Confirm unpinning {kind} {label} from {workspace}',
  'aria.cancelUnpin': 'Cancel unpinning {kind} {label} in {workspace}',
  'aria.expandSection': 'Expand {section}',
  'aria.collapseSection': 'Collapse {section}',
  'aria.retryAction': 'Retry {action}',
  'aria.previousPage': 'Show previous page of {section}',
  'aria.nextPage': 'Show next page of {section}',
  'aria.dismissNotice': 'Dismiss notice',

  // Target kinds, badges & context formatting
  'kind.session': 'Session',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Terminal only',
  'badge.alreadyPinned': 'Pinned',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Available',
  'availability.unavailable': 'Unavailable',
  'availability.unverified': 'Unverified',
  'agentState.working': 'Working',
  'agentState.blocked': 'Blocked',
  'agentState.waiting': 'Waiting',
  'agentState.done': 'Done',

  // Empty states
  'empty.pinsTitle': 'No pins yet',
  'empty.pinsDescription':
    'Pin live agent sessions or terminal panes from any workspace to jump back in one click.',
  'empty.noWorkspaces': 'No workspaces are currently available to browse.',
  'empty.noFocusedWorkspace':
    'No workspace is currently focused. Browse all workspaces below to pin a target.',
  'empty.noCandidates': 'No live sessions or terminal panes were found in {workspace}.',
  'empty.allPinned': 'Every live target in {workspace} is already pinned.',
  'empty.selectWorkspacePrompt':
    'Choose a workspace to view its live sessions and terminal panes.',

  // Loading & pending states
  'loading.initial': 'Loading saved pins...',
  'loading.refreshing': 'Refreshing availability...',
  'loading.workspaces': 'Loading workspaces...',
  'loading.focused': 'Loading current workspace targets...',
  'loading.candidates': 'Loading live targets for {workspace}...',
  'pending.pinning': 'Pinning {label}...',
  'pending.focusing': 'Jumping to {label}...',
  'pending.unpinning': 'Removing {label}...',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces':
    'Showing a partial workspace list because Orca truncated the result. Refresh to check again.',
  'notice.truncatedCandidates':
    'Showing a partial target list for {workspace} because Orca truncated the result. Only verified targets are offered.',
  'notice.truncatedPins':
    'Some workspaces or terminals were truncated by Orca, so unverified pins could not be confirmed.',
  'notice.sessionsUnsupported':
    'Scoped session discovery requires a newer Orca version. Verified terminal panes remain available.',
  'notice.focusUnsupported':
    'Jumping to terminal panes is unavailable in this Orca environment.',
  'notice.partialDiscovery':
    'Live discovery was incomplete. Saved pins remain visible, and you can refresh to recheck.',

  // Recovery & status notices
  'notice.pinAdded': 'Pinned {label}.',
  'notice.alreadyPinned': '{label} is already pinned.',
  'notice.pinRemoved': 'Unpinned {label}.',
  'notice.pinReordered': 'Moved {label} to position {position} of {total}.',
  'notice.reorderStale':
    'Saved pins changed before this reorder completed. Refresh to try again.',
  'notice.pinsDeleted': 'Deleted pins that were not found ({count}).',
  'notice.pruneStale':
    'Saved pins changed after this refresh, so nothing was deleted. Refresh to check again.',
  'notice.focusNotConfirmed':
    'Orca did not switch to {label}. The pin is still saved so you can try again.',
  'notice.unavailablePin':
    'This target is currently unavailable. Jump is disabled; refresh to recheck or unpin to remove the record.',
  'notice.unverifiedPin':
    'This target could not be verified from the latest discovery result. Jump is disabled until refresh confirms it, or you can unpin it.',
  'notice.storageReadOnly':
    'Saved pin data could not be validated. Edits are disabled until a reload succeeds.',
  'notice.safeUnpinGuidance':
    'Unpinning removes only this saved shortcut and never closes or modifies the underlying session or terminal.',
  'notice.operationFailed': '{operation} failed: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Previous',
  'pagination.next': 'Next',
  'pagination.indicator': 'Page {page} of {total}',
  'pagination.showingRange': 'Showing {start}–{end} of {total}',

  // Stable PinReasonCode explanations
  'reason.invalid_params':
    'This request could not be processed because the target details were invalid. Refresh the list and try again.',
  'reason.not_saved':
    'This target is no longer in your saved pins. Refresh the list to view your current pins.',
  'reason.not_found':
    'This target is no longer running. Refresh to recheck availability, or unpin it.',
  'reason.workspace_missing':
    "This pin's workspace is not currently available in Orca. Reopen the workspace and refresh, or unpin it.",
  'reason.no_live_terminal':
    'This session does not currently have a live terminal pane to focus. Refresh after it reconnects, or unpin it.',
  'reason.ambiguous_target':
    'Multiple live targets matched this pin, so Orca did not jump to avoid switching to the wrong pane. Refresh to recheck or unpin it.',
  'reason.truncated_lookup':
    'Orca returned only part of the workspace or terminal list, so this target could not be verified. Refresh to try again.',
  'reason.sessions_unsupported':
    'This version of Orca does not support listing agent sessions for another workspace. Verified terminal panes can still be pinned and jumped to.',
  'reason.focus_unsupported':
    'Jumping to terminal panes is not supported in this Orca environment.',
  'reason.focus_not_confirmed':
    'Orca did not confirm switching to this pane. Your pin was kept; try jumping again.',
  'reason.permission_denied':
    'Global Pins does not have permission to complete this action. Review the plugin permissions in Orca and try again.',
  'reason.timeout': 'Orca took too long to respond. Try the action again.',
  'reason.rate_limited': 'Too many requests were sent to Orca. Wait a moment and try again.',
  'reason.host_unavailable':
    'Orca could not reach the target host right now. Refresh once the host is connected.',
  'reason.corrupt_storage':
    'Saved pin data could not be read cleanly. Edits are disabled to protect your data; reload to try reading again.',
  'reason.unsupported_version':
    'Saved pin data was created by a newer version of Global Pins. Edits are disabled until you update the plugin or reload.',
  'reason.size_limit_exceeded':
    "The pin list reached Orca's storage size limit. Unpin an existing item before adding another.",
  'reason.cancelled':
    'The action was cancelled before it finished. Try again if you still want to run it.',
  'reason.action_failed':
    'Something went wrong while completing this action. Try again or refresh the list.'
} as const satisfies Record<string, string>

export type MessageKey = keyof typeof EN_MESSAGES

/** A complete translation of the English catalog. */
export type MessageCatalog = Readonly<Record<MessageKey, string>>
