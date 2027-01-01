import type { MessageCatalog } from './en'

/** German catalog. */
export const DE_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Globale Pins',
  'panel.pinnedHeading': 'Angeheftet ({count})',
  'panel.pinnedHeadingEmpty': 'Angeheftet',
  'panel.currentWorkspaceHeading': 'Aktueller Arbeitsbereich',
  'panel.addHeading': 'Pin hinzufügen',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Arbeitsbereich',
  'picker.workspacePlaceholder': 'Arbeitsbereich auswählen',
  'picker.candidateLabel': 'Ziel',
  'picker.candidatePlaceholder': 'Sitzung oder Terminal auswählen',

  // Primary & secondary actions
  'action.pin': 'Anheften',
  'action.jump': 'Springen',
  'action.unpin': 'Lösen',
  'action.refresh': 'Aktualisieren',
  'action.retry': 'Erneut versuchen',
  'action.reload': 'Neu laden',
  'action.dismiss': 'Ausblenden',
  'action.keepPins': 'Pins behalten',
  'action.deletePins': 'Pins löschen',
  'action.cancelUnpin': 'Abbrechen',
  'action.confirmUnpin': 'Pin lösen',
  'action.reorder': 'Neu anordnen',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Angeheftete Ziele nicht gefunden ({count})',
  'dialog.pruneBody': 'Beim Aktualisieren wurden diese gespeicherten Sitzungen oder Terminals in Orca nicht gefunden. Beim Löschen werden nur die gespeicherten Pins entfernt; in Orca wird nichts geschlossen oder geändert. Wenn ein Server oder Arbeitsbereich nur vorübergehend nicht verfügbar ist, behalte die Pins und aktualisiere später erneut.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Pin für dieses Ziel lösen?',
  'dialog.unpinBody': 'Diesen gespeicherten Pin aus „Globale Pins“ entfernen? Dabei wird nur die gespeicherte Verknüpfung entfernt; die zugehörige Sitzung oder das Terminal wird weder geschlossen noch geändert.',

  // Accessible labels with target context
  'aria.refreshPins': 'Angeheftete Ziele aktualisieren',
  'aria.reloadPins': 'Gespeicherte Pins neu laden',
  'aria.selectWorkspace': 'Arbeitsbereich auswählen, um anheftbare Ziele zu durchsuchen',
  'aria.selectCandidate': 'Aktive Sitzung oder aktives Terminal aus {workspace} zum Anheften auswählen',
  'aria.pinSelected': '{label} aus {workspace} anheften',
  'aria.pinSelectedGeneric': 'Ausgewähltes Ziel anheften',
  'aria.quickPinTarget': '{kind} {label} aus {workspace} anheften',
  'aria.jumpTarget': 'Zu {kind} {label} in {workspace} springen',
  'aria.unpinTarget': 'Pin für {kind} {label} in {workspace} lösen',
  'aria.confirmUnpin': 'Lösen des Pins für {kind} {label} in {workspace} bestätigen',
  'aria.cancelUnpin': 'Lösen des Pins für {kind} {label} in {workspace} abbrechen',
  'aria.expandSection': '„{section}“ ausklappen',
  'aria.collapseSection': '„{section}“ einklappen',
  'aria.retryAction': '„{action}“ erneut versuchen',
  'aria.previousPage': 'Vorherige Seite von „{section}“ anzeigen',
  'aria.nextPage': 'Nächste Seite von „{section}“ anzeigen',
  'aria.dismissNotice': 'Hinweis ausblenden',

  // Target kinds, badges & context formatting
  'kind.session': 'Sitzung',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Nur Terminal',
  'badge.alreadyPinned': 'Angeheftet',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Verfügbar',
  'availability.unavailable': 'Nicht verfügbar',
  'availability.unverified': 'Nicht verifiziert',
  'agentState.working': 'In Arbeit',
  'agentState.blocked': 'Blockiert',
  'agentState.waiting': 'Wartend',
  'agentState.done': 'Abgeschlossen',

  // Empty states
  'empty.pinsTitle': 'Noch keine Pins',
  'empty.pinsDescription': 'Hefte aktive Agenten-Sitzungen oder Terminalbereiche aus beliebigen Arbeitsbereichen an, um mit einem Klick zurückzukehren.',
  'empty.noWorkspaces': 'Derzeit sind keine Arbeitsbereiche zum Durchsuchen verfügbar.',
  'empty.noFocusedWorkspace': 'Derzeit ist kein Arbeitsbereich fokussiert. Durchsuche unten alle Arbeitsbereiche, um ein Ziel anzuheften.',
  'empty.noCandidates': 'In {workspace} wurden keine aktiven Sitzungen oder Terminalbereiche gefunden.',
  'empty.allPinned': 'Alle aktiven Ziele in {workspace} sind bereits angeheftet.',
  'empty.selectWorkspacePrompt': 'Wähle einen Arbeitsbereich aus, um seine aktiven Sitzungen und Terminalbereiche anzuzeigen.',

  // Loading & pending states
  'loading.initial': 'Gespeicherte Pins werden geladen…',
  'loading.refreshing': 'Verfügbarkeit wird aktualisiert…',
  'loading.workspaces': 'Arbeitsbereiche werden geladen…',
  'loading.focused': 'Ziele im aktuellen Arbeitsbereich werden geladen…',
  'loading.candidates': 'Aktive Ziele für {workspace} werden geladen…',
  'pending.pinning': '{label} wird angeheftet…',
  'pending.focusing': 'Sprung zu {label}…',
  'pending.unpinning': '{label} wird entfernt…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca hat das Ergebnis gekürzt, daher ist die Liste der Arbeitsbereiche unvollständig. Aktualisiere, um es erneut zu prüfen.',
  'notice.truncatedCandidates': 'Orca hat das Ergebnis gekürzt, daher ist die Zielliste für {workspace} unvollständig. Nur verifizierte Ziele werden angeboten.',
  'notice.truncatedPins': 'Orca hat die Liste der Arbeitsbereiche oder Terminals gekürzt, daher konnten nicht verifizierte Pins nicht bestätigt werden.',
  'notice.sessionsUnsupported': 'Die Sitzungssuche nach Arbeitsbereich erfordert eine neuere Orca-Version. Verifizierte Terminalbereiche bleiben verfügbar.',
  'notice.focusUnsupported': 'In dieser Orca-Umgebung kann nicht zu Terminalbereichen gesprungen werden.',
  'notice.partialDiscovery': 'Die aktiven Ziele wurden nicht vollständig ermittelt. Gespeicherte Pins bleiben sichtbar; du kannst aktualisieren, um sie erneut zu prüfen.',

  // Recovery & status notices
  'notice.pinAdded': '{label} angeheftet.',
  'notice.alreadyPinned': '{label} ist bereits angeheftet.',
  'notice.pinRemoved': 'Pin für {label} gelöst.',
  'notice.pinReordered': '{label} auf Position {position} von {total} verschoben.',
  'notice.reorderStale': 'Die gespeicherten Pins haben sich geändert, bevor das Neuanordnen abgeschlossen war. Aktualisiere und versuche es erneut.',
  'notice.pinsDeleted': 'Nicht gefundene Pins gelöscht ({count}).',
  'notice.pruneStale': 'Die gespeicherten Pins haben sich nach dem Aktualisieren geändert, daher wurde nichts gelöscht. Aktualisiere, um sie erneut zu prüfen.',
  'notice.focusNotConfirmed': 'Orca hat nicht zu {label} gewechselt. Der Pin ist weiterhin gespeichert, du kannst es also erneut versuchen.',
  'notice.unavailablePin': 'Dieses Ziel ist derzeit nicht verfügbar, daher ist Springen deaktiviert. Aktualisiere, um es erneut zu prüfen, oder löse den Pin, um den Eintrag zu entfernen.',
  'notice.unverifiedPin': 'Dieses Ziel konnte anhand des letzten Suchergebnisses nicht verifiziert werden. Springen ist deaktiviert, bis eine Aktualisierung es bestätigt. Du kannst den Pin auch lösen.',
  'notice.storageReadOnly': 'Die gespeicherten Pin-Daten konnten nicht validiert werden. Änderungen sind deaktiviert, bis das Neuladen gelingt.',
  'notice.safeUnpinGuidance': 'Beim Lösen wird nur diese gespeicherte Verknüpfung entfernt; die zugehörige Sitzung oder das Terminal wird weder geschlossen noch geändert.',
  'notice.operationFailed': '{operation} fehlgeschlagen: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Zurück',
  'pagination.next': 'Weiter',
  'pagination.indicator': 'Seite {page} von {total}',
  'pagination.showingRange': '{start}–{end} von {total} werden angezeigt',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'Diese Anfrage konnte nicht verarbeitet werden, weil die Zielangaben ungültig waren. Aktualisiere die Liste und versuche es erneut.',
  'reason.not_saved': 'Dieses Ziel gehört nicht mehr zu deinen gespeicherten Pins. Aktualisiere die Liste, um deine aktuellen Pins zu sehen.',
  'reason.not_found': 'Dieses Ziel läuft nicht mehr. Aktualisiere, um die Verfügbarkeit erneut zu prüfen, oder löse den Pin.',
  'reason.workspace_missing': 'Der Arbeitsbereich dieses Pins ist in Orca derzeit nicht verfügbar. Öffne ihn erneut und aktualisiere, oder löse den Pin.',
  'reason.no_live_terminal': 'Diese Sitzung hat derzeit keinen aktiven Terminalbereich, der fokussiert werden kann. Aktualisiere, sobald sie wieder verbunden ist, oder löse den Pin.',
  'reason.ambiguous_target': 'Mehrere aktive Ziele passen zu diesem Pin. Orca ist nicht gesprungen, um nicht zum falschen Bereich zu wechseln. Aktualisiere, um es erneut zu prüfen, oder löse den Pin.',
  'reason.truncated_lookup': 'Orca hat nur einen Teil der Arbeitsbereichs- oder Terminalliste zurückgegeben, daher konnte dieses Ziel nicht verifiziert werden. Aktualisiere, um es erneut zu versuchen.',
  'reason.sessions_unsupported': 'Diese Orca-Version kann keine Agenten-Sitzungen anderer Arbeitsbereiche auflisten. Verifizierte Terminalbereiche kannst du weiterhin anheften und anspringen.',
  'reason.focus_unsupported': 'Das Springen zu Terminalbereichen wird in dieser Orca-Umgebung nicht unterstützt.',
  'reason.focus_not_confirmed': 'Orca hat den Wechsel zu diesem Bereich nicht bestätigt. Dein Pin wurde beibehalten; versuche erneut zu springen.',
  'reason.permission_denied': 'Global Pins hat keine Berechtigung für diese Aktion. Prüfe die Plugin-Berechtigungen in Orca und versuche es erneut.',
  'reason.timeout': 'Orca hat zu lange nicht geantwortet. Versuche es erneut.',
  'reason.rate_limited': 'Es wurden zu viele Anfragen an Orca gesendet. Warte einen Moment und versuche es erneut.',
  'reason.host_unavailable': 'Orca konnte den Ziel-Host gerade nicht erreichen. Aktualisiere, sobald der Host verbunden ist.',
  'reason.corrupt_storage': 'Die gespeicherten Pin-Daten konnten nicht fehlerfrei gelesen werden. Zum Schutz deiner Daten sind Änderungen deaktiviert; lade neu, um es erneut zu versuchen.',
  'reason.unsupported_version': 'Die gespeicherten Pin-Daten wurden mit einer neueren Version von Global Pins erstellt. Änderungen sind deaktiviert, bis du das Plugin aktualisierst oder die Daten neu lädst.',
  'reason.size_limit_exceeded': 'Die Pin-Liste hat die Speichergrenze von Orca erreicht. Löse einen vorhandenen Pin, bevor du einen weiteren hinzufügst.',
  'reason.cancelled': 'Die Aktion wurde abgebrochen, bevor sie abgeschlossen war. Versuche es erneut, wenn du sie weiterhin ausführen möchtest.',
  'reason.action_failed': 'Beim Ausführen dieser Aktion ist ein Fehler aufgetreten. Versuche es erneut oder aktualisiere die Liste.'
}
