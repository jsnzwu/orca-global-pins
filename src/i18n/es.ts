import type { MessageCatalog } from './en'

/** Spanish catalog. */
export const ES_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Fijados globales',
  'panel.pinnedHeading': 'Fijados ({count})',
  'panel.pinnedHeadingEmpty': 'Fijados',
  'panel.currentWorkspaceHeading': 'Espacio de trabajo actual',
  'panel.addHeading': 'Añadir un elemento fijado',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Espacio de trabajo',
  'picker.workspacePlaceholder': 'Selecciona un espacio de trabajo',
  'picker.candidateLabel': 'Destino',
  'picker.candidatePlaceholder': 'Selecciona una sesión o un terminal',

  // Primary & secondary actions
  'action.pin': 'Fijar',
  'action.jump': 'Ir',
  'action.unpin': 'Desfijar',
  'action.refresh': 'Actualizar',
  'action.retry': 'Reintentar',
  'action.reload': 'Recargar',
  'action.dismiss': 'Descartar',
  'action.keepPins': 'Conservar',
  'action.deletePins': 'Eliminar fijados',
  'action.cancelUnpin': 'Cancelar',
  'action.confirmUnpin': 'Confirmar y desfijar',
  'action.reorder': 'Reordenar',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Destinos fijados no encontrados ({count})',
  'dialog.pruneBody': 'Al actualizar, no se encontraron en Orca estas sesiones o terminales guardados. Al eliminarlos solo se quitan los elementos fijados guardados; en Orca no se cierra ni se modifica nada. Si la indisponibilidad de un servidor o espacio de trabajo es solo temporal, consérvalos y vuelve a actualizar más tarde.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': '¿Desfijar este destino?',
  'dialog.unpinBody': '¿Quitar este elemento guardado de Fijados globales? Al desfijarlo solo se quita el acceso directo guardado; la sesión o el terminal original no se cierra ni se modifica.',

  // Accessible labels with target context
  'aria.refreshPins': 'Actualizar los destinos fijados',
  'aria.reloadPins': 'Recargar los elementos fijados guardados',
  'aria.selectWorkspace': 'Elige un espacio de trabajo para explorar los destinos que se pueden fijar',
  'aria.selectCandidate': 'Elige una sesión o un terminal activo de {workspace} para fijarlo',
  'aria.pinSelected': 'Fijar {label} de {workspace}',
  'aria.pinSelectedGeneric': 'Fijar el destino seleccionado',
  'aria.quickPinTarget': 'Fijar {kind} {label} de {workspace}',
  'aria.jumpTarget': 'Ir a {kind} {label} en {workspace}',
  'aria.unpinTarget': 'Desfijar {kind} {label} de {workspace}',
  'aria.confirmUnpin': 'Confirmar que se desfija {kind} {label} de {workspace}',
  'aria.cancelUnpin': 'Cancelar y mantener fijado: {kind} {label} en {workspace}',
  'aria.expandSection': 'Expandir «{section}»',
  'aria.collapseSection': 'Contraer «{section}»',
  'aria.retryAction': 'Reintentar «{action}»',
  'aria.previousPage': 'Mostrar la página anterior de «{section}»',
  'aria.nextPage': 'Mostrar la página siguiente de «{section}»',
  'aria.dismissNotice': 'Descartar el aviso',

  // Target kinds, badges & context formatting
  'kind.session': 'Sesión',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Solo terminal',
  'badge.alreadyPinned': 'Fijado',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Disponible',
  'availability.unavailable': 'No disponible',
  'availability.unverified': 'Sin verificar',
  'agentState.working': 'Trabajando',
  'agentState.blocked': 'Bloqueado',
  'agentState.waiting': 'En espera',
  'agentState.done': 'Completado',

  // Empty states
  'empty.pinsTitle': 'Aún no hay elementos fijados',
  'empty.pinsDescription': 'Fija sesiones de agente o paneles de terminal activos de cualquier espacio de trabajo para volver a ellos con un clic.',
  'empty.noWorkspaces': 'Ahora mismo no hay espacios de trabajo para explorar.',
  'empty.noFocusedWorkspace': 'Ahora mismo no hay ningún espacio de trabajo enfocado. Explora todos los espacios de trabajo más abajo para fijar un destino.',
  'empty.noCandidates': 'No se encontraron sesiones ni paneles de terminal activos en {workspace}.',
  'empty.allPinned': 'Todos los destinos activos de {workspace} ya están fijados.',
  'empty.selectWorkspacePrompt': 'Elige un espacio de trabajo para ver sus sesiones y paneles de terminal activos.',

  // Loading & pending states
  'loading.initial': 'Cargando los elementos fijados…',
  'loading.refreshing': 'Actualizando la disponibilidad…',
  'loading.workspaces': 'Cargando los espacios de trabajo…',
  'loading.focused': 'Cargando los destinos del espacio de trabajo actual…',
  'loading.candidates': 'Cargando los destinos activos de {workspace}…',
  'pending.pinning': 'Fijando {label}…',
  'pending.focusing': 'Yendo a {label}…',
  'pending.unpinning': 'Quitando {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'La lista de espacios de trabajo está incompleta porque Orca truncó el resultado. Actualiza para volver a comprobarlo.',
  'notice.truncatedCandidates': 'La lista de destinos de {workspace} está incompleta porque Orca truncó el resultado. Solo se ofrecen destinos verificados.',
  'notice.truncatedPins': 'Orca truncó la lista de espacios de trabajo o terminales, así que no se pudieron confirmar los elementos fijados sin verificar.',
  'notice.sessionsUnsupported': 'Buscar sesiones por espacio de trabajo requiere una versión más reciente de Orca. Los paneles de terminal verificados siguen disponibles.',
  'notice.focusUnsupported': 'En este entorno de Orca no se puede ir a los paneles de terminal.',
  'notice.partialDiscovery': 'No se encontraron todos los destinos activos. Los elementos fijados siguen visibles y puedes actualizar para volver a comprobarlos.',

  // Recovery & status notices
  'notice.pinAdded': 'Se fijó {label}.',
  'notice.alreadyPinned': '{label} ya está en la lista de fijados.',
  'notice.pinRemoved': 'Se desfijó {label}.',
  'notice.pinReordered': 'Se movió {label} a la posición {position} de {total}.',
  'notice.reorderStale': 'Los elementos fijados cambiaron antes de que terminara la reordenación. Actualiza y vuelve a intentarlo.',
  'notice.pinsDeleted': 'Se eliminaron los elementos fijados que no se encontraron ({count}).',
  'notice.pruneStale': 'Los elementos fijados cambiaron después de actualizar, así que no se eliminó nada. Actualiza para volver a comprobarlos.',
  'notice.focusNotConfirmed': 'Orca no cambió a {label}. El elemento fijado sigue guardado, así que puedes volver a intentarlo.',
  'notice.unavailablePin': 'Este destino no está disponible ahora mismo, así que no se puede ir a él. Actualiza para volver a comprobarlo o desfíjalo para quitar el registro.',
  'notice.unverifiedPin': 'No se pudo verificar este destino con el último resultado de búsqueda. No podrás ir a él hasta que una actualización lo confirme; también puedes desfijarlo.',
  'notice.storageReadOnly': 'No se pudieron validar los datos guardados de los elementos fijados. La edición está desactivada hasta que se recarguen correctamente.',
  'notice.safeUnpinGuidance': 'Al desfijar solo se quita este acceso directo guardado; la sesión o el terminal original no se cierra ni se modifica.',
  'notice.operationFailed': 'Error en «{operation}»: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Anterior',
  'pagination.next': 'Siguiente',
  'pagination.indicator': 'Página {page} de {total}',
  'pagination.showingRange': 'Mostrando {start}–{end} de {total}',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'No se pudo procesar la solicitud porque los datos del destino no eran válidos. Actualiza la lista y vuelve a intentarlo.',
  'reason.not_saved': 'Este destino ya no está entre tus elementos fijados. Actualiza la lista para ver los actuales.',
  'reason.not_found': 'Este destino ya no está en ejecución. Actualiza para volver a comprobarlo o desfíjalo.',
  'reason.workspace_missing': 'El espacio de trabajo de este elemento no está disponible en Orca ahora mismo. Vuelve a abrirlo y actualiza, o desfija el elemento.',
  'reason.no_live_terminal': 'Esta sesión no tiene ahora mismo un panel de terminal activo que enfocar. Actualiza cuando se vuelva a conectar o desfíjala.',
  'reason.ambiguous_target': 'Varios destinos activos coinciden con este elemento, así que Orca no cambió de panel para no abrir el equivocado. Actualiza para volver a comprobarlo o desfíjalo.',
  'reason.truncated_lookup': 'Orca devolvió solo una parte de la lista de espacios de trabajo o terminales, así que no se pudo verificar este destino. Actualiza para volver a intentarlo.',
  'reason.sessions_unsupported': 'Esta versión de Orca no permite listar las sesiones de agente de otro espacio de trabajo. Aún puedes fijar paneles de terminal verificados e ir a ellos.',
  'reason.focus_unsupported': 'Este entorno de Orca no permite ir a los paneles de terminal.',
  'reason.focus_not_confirmed': 'Orca no confirmó el cambio a este panel. El elemento sigue fijado; vuelve a intentar ir a él.',
  'reason.permission_denied': 'Global Pins no tiene permiso para completar esta acción. Revisa los permisos del plugin en Orca y vuelve a intentarlo.',
  'reason.timeout': 'Orca tardó demasiado en responder. Vuelve a intentarlo.',
  'reason.rate_limited': 'Se enviaron demasiadas solicitudes a Orca. Espera un momento y vuelve a intentarlo.',
  'reason.host_unavailable': 'Orca no pudo conectar con el host de destino. Actualiza cuando el host esté conectado.',
  'reason.corrupt_storage': 'No se pudieron leer correctamente los datos guardados de los elementos fijados. La edición está desactivada para protegerlos; recarga para intentar leerlos de nuevo.',
  'reason.unsupported_version': 'Los datos guardados de los elementos fijados se crearon con una versión más reciente de Global Pins. La edición está desactivada hasta que actualices el plugin o recargues los datos.',
  'reason.size_limit_exceeded': 'La lista de fijados alcanzó el límite de almacenamiento de Orca. Desfija un elemento antes de añadir otro.',
  'reason.cancelled': 'La acción se canceló antes de terminar. Vuelve a intentarlo si aún quieres ejecutarla.',
  'reason.action_failed': 'Algo salió mal al completar esta acción. Vuelve a intentarlo o actualiza la lista.'
}
