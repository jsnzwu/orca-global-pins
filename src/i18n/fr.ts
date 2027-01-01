import type { MessageCatalog } from './en'

/** French catalog. */
export const FR_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Épingles globales',
  'panel.pinnedHeading': 'Épinglés ({count})',
  'panel.pinnedHeadingEmpty': 'Épinglés',
  'panel.currentWorkspaceHeading': 'Espace de travail actuel',
  'panel.addHeading': 'Ajouter une épingle',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Espace de travail',
  'picker.workspacePlaceholder': 'Sélectionnez un espace de travail',
  'picker.candidateLabel': 'Cible',
  'picker.candidatePlaceholder': 'Sélectionnez une session ou un terminal',

  // Primary & secondary actions
  'action.pin': 'Épingler',
  'action.jump': 'Accéder',
  'action.unpin': 'Désépingler',
  'action.refresh': 'Actualiser',
  'action.retry': 'Réessayer',
  'action.reload': 'Recharger',
  'action.dismiss': 'Ignorer',
  'action.keepPins': 'Garder les épingles',
  'action.deletePins': 'Supprimer les épingles',
  'action.cancelUnpin': 'Annuler',
  'action.confirmUnpin': 'Confirmer et désépingler',
  'action.reorder': 'Réorganiser',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Cibles épinglées introuvables ({count})',
  'dialog.pruneBody': 'Lors de l’actualisation, ces sessions ou terminaux enregistrés sont restés introuvables dans Orca. La suppression retire uniquement les épingles enregistrées ; rien n’est fermé ni modifié dans Orca. Si un serveur ou un espace de travail n’est indisponible que temporairement, gardez-les et actualisez plus tard.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Désépingler cette cible ?',
  'dialog.unpinBody': 'Retirer cette épingle enregistrée des Épingles globales ? Seul le raccourci enregistré est retiré ; la session ou le terminal d’origine n’est ni fermé ni modifié.',

  // Accessible labels with target context
  'aria.refreshPins': 'Actualiser les cibles épinglées',
  'aria.reloadPins': 'Recharger les épingles enregistrées',
  'aria.selectWorkspace': 'Choisissez un espace de travail pour parcourir les cibles à épingler',
  'aria.selectCandidate': 'Choisissez une session ou un terminal actif de {workspace} à épingler',
  'aria.pinSelected': 'Épingler {label} de {workspace}',
  'aria.pinSelectedGeneric': 'Épingler la cible sélectionnée',
  'aria.quickPinTarget': 'Épingler {kind} {label} de {workspace}',
  'aria.jumpTarget': 'Accéder à {kind} {label} dans {workspace}',
  'aria.unpinTarget': 'Désépingler {kind} {label} de {workspace}',
  'aria.confirmUnpin': 'Confirmer le retrait de l’épingle : {kind} {label} de {workspace}',
  'aria.cancelUnpin': 'Annuler et garder l’épingle : {kind} {label} dans {workspace}',
  'aria.expandSection': 'Développer « {section} »',
  'aria.collapseSection': 'Réduire « {section} »',
  'aria.retryAction': 'Réessayer « {action} »',
  'aria.previousPage': 'Afficher la page précédente de « {section} »',
  'aria.nextPage': 'Afficher la page suivante de « {section} »',
  'aria.dismissNotice': 'Ignorer l’avis',

  // Target kinds, badges & context formatting
  'kind.session': 'Session',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Terminal seul',
  'badge.alreadyPinned': 'Épinglé',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Disponible',
  'availability.unavailable': 'Indisponible',
  'availability.unverified': 'Non vérifié',
  'agentState.working': 'En cours',
  'agentState.blocked': 'Bloqué',
  'agentState.waiting': 'En attente',
  'agentState.done': 'Terminé',

  // Empty states
  'empty.pinsTitle': 'Aucune épingle pour l’instant',
  'empty.pinsDescription': 'Épinglez des sessions d’agent ou des volets de terminal actifs de n’importe quel espace de travail pour y revenir en un clic.',
  'empty.noWorkspaces': 'Aucun espace de travail à parcourir pour le moment.',
  'empty.noFocusedWorkspace': 'Aucun espace de travail n’est actif pour le moment. Parcourez tous les espaces de travail ci-dessous pour épingler une cible.',
  'empty.noCandidates': 'Aucune session ni aucun volet de terminal actif dans {workspace}.',
  'empty.allPinned': 'Toutes les cibles actives de {workspace} sont déjà épinglées.',
  'empty.selectWorkspacePrompt': 'Choisissez un espace de travail pour afficher ses sessions et volets de terminal actifs.',

  // Loading & pending states
  'loading.initial': 'Chargement des épingles enregistrées…',
  'loading.refreshing': 'Actualisation de la disponibilité…',
  'loading.workspaces': 'Chargement des espaces de travail…',
  'loading.focused': 'Chargement des cibles de l’espace de travail actuel…',
  'loading.candidates': 'Chargement des cibles actives de {workspace}…',
  'pending.pinning': 'Épinglage de {label}…',
  'pending.focusing': 'Accès à {label}…',
  'pending.unpinning': 'Retrait de {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'La liste des espaces de travail est incomplète, car Orca a tronqué le résultat. Actualisez pour vérifier à nouveau.',
  'notice.truncatedCandidates': 'La liste des cibles de {workspace} est incomplète, car Orca a tronqué le résultat. Seules les cibles vérifiées sont proposées.',
  'notice.truncatedPins': 'Orca a tronqué la liste des espaces de travail ou des terminaux ; les épingles non vérifiées n’ont donc pas pu être confirmées.',
  'notice.sessionsUnsupported': 'La recherche de sessions par espace de travail nécessite une version plus récente d’Orca. Les volets de terminal vérifiés restent disponibles.',
  'notice.focusUnsupported': 'Il est impossible d’accéder aux volets de terminal dans cet environnement Orca.',
  'notice.partialDiscovery': 'Les cibles actives n’ont pas toutes été trouvées. Les épingles enregistrées restent visibles et vous pouvez actualiser pour vérifier à nouveau.',

  // Recovery & status notices
  'notice.pinAdded': '{label} a été épinglé.',
  'notice.alreadyPinned': '{label} est déjà épinglé.',
  'notice.pinRemoved': '{label} a été désépinglé.',
  'notice.pinReordered': '{label} a été déplacé en position {position} sur {total}.',
  'notice.reorderStale': 'Les épingles enregistrées ont changé avant la fin de la réorganisation. Actualisez et réessayez.',
  'notice.pinsDeleted': 'Épingles introuvables supprimées ({count}).',
  'notice.pruneStale': 'Les épingles enregistrées ont changé après l’actualisation ; rien n’a donc été supprimé. Actualisez pour vérifier à nouveau.',
  'notice.focusNotConfirmed': 'Orca n’a pas basculé vers {label}. L’épingle est toujours enregistrée ; vous pouvez réessayer.',
  'notice.unavailablePin': 'Cette cible est actuellement indisponible et vous ne pouvez pas y accéder. Actualisez pour vérifier à nouveau ou désépinglez-la pour retirer l’entrée.',
  'notice.unverifiedPin': 'Cette cible n’a pas pu être vérifiée lors de la dernière recherche. Vous ne pourrez pas y accéder tant qu’une actualisation ne l’aura pas confirmée. Vous pouvez aussi la désépingler.',
  'notice.storageReadOnly': 'Les données d’épingles enregistrées n’ont pas pu être validées. Les modifications sont désactivées jusqu’à un rechargement réussi.',
  'notice.safeUnpinGuidance': 'Désépingler retire uniquement ce raccourci enregistré ; la session ou le terminal d’origine n’est ni fermé ni modifié.',
  'notice.operationFailed': 'Échec de l’action « {operation} » : {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Précédent',
  'pagination.next': 'Suivant',
  'pagination.indicator': 'Page {page} sur {total}',
  'pagination.showingRange': 'Affichage de {start}–{end} sur {total}',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'Cette demande n’a pas pu être traitée, car les informations de la cible n’étaient pas valides. Actualisez la liste et réessayez.',
  'reason.not_saved': 'Cette cible ne fait plus partie de vos épingles enregistrées. Actualisez la liste pour voir vos épingles actuelles.',
  'reason.not_found': 'Cette cible n’est plus en cours d’exécution. Actualisez pour vérifier à nouveau ou désépinglez-la.',
  'reason.workspace_missing': 'L’espace de travail de cette épingle n’est pas disponible dans Orca pour le moment. Rouvrez-le et actualisez, ou désépinglez la cible.',
  'reason.no_live_terminal': 'Cette session n’a actuellement aucun volet de terminal actif à afficher. Actualisez une fois qu’elle est reconnectée ou désépinglez-la.',
  'reason.ambiguous_target': 'Plusieurs cibles actives correspondent à cette épingle. Orca n’a pas changé de volet pour éviter d’ouvrir le mauvais. Actualisez pour vérifier à nouveau ou désépinglez la cible.',
  'reason.truncated_lookup': 'Orca n’a renvoyé qu’une partie de la liste des espaces de travail ou des terminaux ; cette cible n’a donc pas pu être vérifiée. Actualisez pour réessayer.',
  'reason.sessions_unsupported': 'Cette version d’Orca ne permet pas de lister les sessions d’agent d’un autre espace de travail. Vous pouvez toujours épingler les volets de terminal vérifiés et y accéder.',
  'reason.focus_unsupported': 'L’accès aux volets de terminal n’est pas pris en charge dans cet environnement Orca.',
  'reason.focus_not_confirmed': 'Orca n’a pas confirmé le passage à ce volet. Votre épingle a été conservée ; essayez d’y accéder à nouveau.',
  'reason.permission_denied': 'Global Pins n’a pas l’autorisation d’effectuer cette action. Vérifiez les autorisations du plugin dans Orca et réessayez.',
  'reason.timeout': 'Orca a mis trop de temps à répondre. Réessayez.',
  'reason.rate_limited': 'Trop de demandes ont été envoyées à Orca. Patientez un instant et réessayez.',
  'reason.host_unavailable': 'Orca n’a pas pu joindre l’hôte cible. Actualisez une fois l’hôte connecté.',
  'reason.corrupt_storage': 'Les données d’épingles enregistrées n’ont pas pu être lues correctement. Les modifications sont désactivées pour protéger vos données ; rechargez pour réessayer la lecture.',
  'reason.unsupported_version': 'Les données d’épingles enregistrées ont été créées par une version plus récente de Global Pins. Les modifications sont désactivées jusqu’à la mise à jour du plugin ou au rechargement des données.',
  'reason.size_limit_exceeded': 'La liste d’épingles a atteint la limite de stockage d’Orca. Désépinglez un élément avant d’en ajouter un autre.',
  'reason.cancelled': 'L’action a été annulée avant la fin. Réessayez si vous souhaitez toujours l’exécuter.',
  'reason.action_failed': 'Un problème est survenu pendant cette action. Réessayez ou actualisez la liste.'
}
