import type { MessageCatalog } from './en'

/** Portuguese (Brazil) catalog, used for every Portuguese region as Orca does. */
export const PT_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Fixados globais',
  'panel.pinnedHeading': 'Fixados ({count})',
  'panel.pinnedHeadingEmpty': 'Fixados',
  'panel.currentWorkspaceHeading': 'Espaço de trabalho atual',
  'panel.addHeading': 'Adicionar item fixado',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Espaço de trabalho',
  'picker.workspacePlaceholder': 'Selecione um espaço de trabalho',
  'picker.candidateLabel': 'Destino',
  'picker.candidatePlaceholder': 'Selecione uma sessão ou um terminal',

  // Primary & secondary actions
  'action.pin': 'Fixar',
  'action.jump': 'Ir',
  'action.unpin': 'Desafixar',
  'action.refresh': 'Atualizar',
  'action.retry': 'Tentar novamente',
  'action.reload': 'Recarregar',
  'action.dismiss': 'Dispensar',
  'action.keepPins': 'Manter fixados',
  'action.deletePins': 'Excluir fixados',
  'action.cancelUnpin': 'Cancelar',
  'action.confirmUnpin': 'Confirmar e desafixar',
  'action.reorder': 'Reordenar',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Destinos fixados não encontrados ({count})',
  'dialog.pruneBody': 'Ao atualizar, estas sessões ou terminais salvos não foram encontrados no Orca. A exclusão remove apenas os itens fixados salvos; nada é fechado nem alterado no Orca. Se um servidor ou espaço de trabalho estiver indisponível apenas temporariamente, mantenha os itens e atualize novamente mais tarde.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Desafixar este destino?',
  'dialog.unpinBody': 'Remover este item salvo de Fixados globais? Desafixar remove apenas o atalho salvo; a sessão ou o terminal original não é fechado nem alterado.',

  // Accessible labels with target context
  'aria.refreshPins': 'Atualizar os destinos fixados',
  'aria.reloadPins': 'Recarregar os itens fixados salvos',
  'aria.selectWorkspace': 'Escolha um espaço de trabalho para ver os destinos que podem ser fixados',
  'aria.selectCandidate': 'Escolha uma sessão ou um terminal ativo de {workspace} para fixar',
  'aria.pinSelected': 'Fixar {label} de {workspace}',
  'aria.pinSelectedGeneric': 'Fixar o destino selecionado',
  'aria.quickPinTarget': 'Fixar {kind} {label} de {workspace}',
  'aria.jumpTarget': 'Ir para {kind} {label} em {workspace}',
  'aria.unpinTarget': 'Desafixar {kind} {label} de {workspace}',
  'aria.confirmUnpin': 'Confirmar e desafixar {kind} {label} de {workspace}',
  'aria.cancelUnpin': 'Cancelar e manter fixado: {kind} {label} em {workspace}',
  'aria.expandSection': 'Expandir “{section}”',
  'aria.collapseSection': 'Recolher “{section}”',
  'aria.retryAction': 'Tentar “{action}” novamente',
  'aria.previousPage': 'Mostrar a página anterior de “{section}”',
  'aria.nextPage': 'Mostrar a próxima página de “{section}”',
  'aria.dismissNotice': 'Dispensar aviso',

  // Target kinds, badges & context formatting
  'kind.session': 'Sessão',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Somente terminal',
  'badge.alreadyPinned': 'Fixado',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Disponível',
  'availability.unavailable': 'Indisponível',
  'availability.unverified': 'Não verificado',
  'agentState.working': 'Trabalhando',
  'agentState.blocked': 'Bloqueado',
  'agentState.waiting': 'Aguardando',
  'agentState.done': 'Concluído',

  // Empty states
  'empty.pinsTitle': 'Nenhum item fixado ainda',
  'empty.pinsDescription': 'Fixe sessões de agente ou painéis de terminal ativos de qualquer espaço de trabalho para voltar a eles com um clique.',
  'empty.noWorkspaces': 'Nenhum espaço de trabalho disponível no momento.',
  'empty.noFocusedWorkspace': 'Nenhum espaço de trabalho está em foco no momento. Veja todos os espaços de trabalho abaixo para fixar um destino.',
  'empty.noCandidates': 'Nenhuma sessão ou painel de terminal ativo foi encontrado em {workspace}.',
  'empty.allPinned': 'Todos os destinos ativos de {workspace} já estão fixados.',
  'empty.selectWorkspacePrompt': 'Escolha um espaço de trabalho para ver as sessões e os painéis de terminal ativos.',

  // Loading & pending states
  'loading.initial': 'Carregando os itens fixados…',
  'loading.refreshing': 'Atualizando a disponibilidade…',
  'loading.workspaces': 'Carregando os espaços de trabalho…',
  'loading.focused': 'Carregando os destinos do espaço de trabalho atual…',
  'loading.candidates': 'Carregando os destinos ativos de {workspace}…',
  'pending.pinning': 'Fixando {label}…',
  'pending.focusing': 'Indo para {label}…',
  'pending.unpinning': 'Removendo {label}…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'A lista de espaços de trabalho está incompleta porque o Orca truncou o resultado. Atualize para verificar novamente.',
  'notice.truncatedCandidates': 'A lista de destinos de {workspace} está incompleta porque o Orca truncou o resultado. Somente destinos verificados são oferecidos.',
  'notice.truncatedPins': 'O Orca truncou a lista de espaços de trabalho ou terminais, por isso não foi possível confirmar os itens fixados não verificados.',
  'notice.sessionsUnsupported': 'Buscar sessões por espaço de trabalho requer uma versão mais recente do Orca. Os painéis de terminal verificados continuam disponíveis.',
  'notice.focusUnsupported': 'Não é possível ir para painéis de terminal neste ambiente do Orca.',
  'notice.partialDiscovery': 'Nem todos os destinos ativos foram encontrados. Os itens fixados continuam visíveis, e você pode atualizar para verificar novamente.',

  // Recovery & status notices
  'notice.pinAdded': '{label} foi fixado.',
  'notice.alreadyPinned': '{label} já está fixado.',
  'notice.pinRemoved': '{label} foi desafixado.',
  'notice.pinReordered': '{label} foi movido para a posição {position} de {total}.',
  'notice.reorderStale': 'Os itens fixados mudaram antes do fim da reordenação. Atualize e tente novamente.',
  'notice.pinsDeleted': 'Itens fixados não encontrados foram excluídos ({count}).',
  'notice.pruneStale': 'Os itens fixados mudaram após a atualização, por isso nada foi excluído. Atualize para verificar novamente.',
  'notice.focusNotConfirmed': 'O Orca não mudou para {label}. O item continua fixado, e você pode tentar novamente.',
  'notice.unavailablePin': 'Este destino está indisponível no momento, por isso não é possível ir até ele. Atualize para verificar novamente ou desafixe-o para remover o registro.',
  'notice.unverifiedPin': 'Não foi possível verificar este destino no último resultado da busca. Só será possível ir até ele quando uma atualização o confirmar. Você também pode desafixá-lo.',
  'notice.storageReadOnly': 'Não foi possível validar os dados salvos dos itens fixados. A edição fica desativada até que o recarregamento seja concluído com sucesso.',
  'notice.safeUnpinGuidance': 'Desafixar remove apenas este atalho salvo; a sessão ou o terminal original não é fechado nem alterado.',
  'notice.operationFailed': 'Falha em “{operation}”: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Anterior',
  'pagination.next': 'Próxima',
  'pagination.indicator': 'Página {page} de {total}',
  'pagination.showingRange': 'Mostrando {start}–{end} de {total}',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'Não foi possível processar a solicitação porque os dados do destino eram inválidos. Atualize a lista e tente novamente.',
  'reason.not_saved': 'Este destino não está mais entre os seus itens fixados. Atualize a lista para ver os itens atuais.',
  'reason.not_found': 'Este destino não está mais em execução. Atualize para verificar novamente ou desafixe-o.',
  'reason.workspace_missing': 'O espaço de trabalho deste item não está disponível no Orca no momento. Abra-o novamente e atualize, ou desafixe o item.',
  'reason.no_live_terminal': 'Esta sessão não tem um painel de terminal ativo para focar no momento. Atualize depois que ela se reconectar ou desafixe-a.',
  'reason.ambiguous_target': 'Vários destinos ativos correspondem a este item, por isso o Orca não mudou de painel para evitar abrir o errado. Atualize para verificar novamente ou desafixe-o.',
  'reason.truncated_lookup': 'O Orca retornou apenas parte da lista de espaços de trabalho ou terminais, por isso não foi possível verificar este destino. Atualize para tentar novamente.',
  'reason.sessions_unsupported': 'Esta versão do Orca não permite listar as sessões de agente de outro espaço de trabalho. Você ainda pode fixar painéis de terminal verificados e ir até eles.',
  'reason.focus_unsupported': 'Este ambiente do Orca não permite ir para painéis de terminal.',
  'reason.focus_not_confirmed': 'O Orca não confirmou a mudança para este painel. O item continua fixado; tente ir até ele novamente.',
  'reason.permission_denied': 'O Global Pins não tem permissão para concluir esta ação. Revise as permissões do plugin no Orca e tente novamente.',
  'reason.timeout': 'O Orca demorou demais para responder. Tente novamente.',
  'reason.rate_limited': 'Muitas solicitações foram enviadas ao Orca. Aguarde um momento e tente novamente.',
  'reason.host_unavailable': 'O Orca não conseguiu acessar o host de destino. Atualize quando o host estiver conectado.',
  'reason.corrupt_storage': 'Não foi possível ler corretamente os dados salvos dos itens fixados. A edição está desativada para proteger seus dados; recarregue para tentar a leitura novamente.',
  'reason.unsupported_version': 'Os dados salvos dos itens fixados foram criados por uma versão mais recente do Global Pins. A edição fica desativada até você atualizar o plugin ou recarregar os dados.',
  'reason.size_limit_exceeded': 'A lista de fixados atingiu o limite de armazenamento do Orca. Desafixe um item antes de adicionar outro.',
  'reason.cancelled': 'A ação foi cancelada antes de terminar. Tente novamente se ainda quiser executá-la.',
  'reason.action_failed': 'Algo deu errado ao concluir esta ação. Tente novamente ou atualize a lista.'
}
