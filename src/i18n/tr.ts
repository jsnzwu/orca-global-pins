import type { MessageCatalog } from './en'

/** Turkish catalog. Names are followed by a noun such as öğe so suffixes never depend on them. */
export const TR_MESSAGES: MessageCatalog = {
  // Panel headings & sections
  'panel.title': 'Genel Sabitlemeler',
  'panel.pinnedHeading': 'Sabitlenenler ({count})',
  'panel.pinnedHeadingEmpty': 'Sabitlenenler',
  'panel.currentWorkspaceHeading': 'Mevcut çalışma alanı',
  'panel.addHeading': 'Sabitleme ekle',

  // Picker labels & placeholders
  'picker.workspaceLabel': 'Çalışma alanı',
  'picker.workspacePlaceholder': 'Çalışma alanı seçin',
  'picker.candidateLabel': 'Hedef',
  'picker.candidatePlaceholder': 'Oturum veya terminal seçin',

  // Primary & secondary actions
  'action.pin': 'Sabitle',
  'action.jump': 'Git',
  'action.unpin': 'Sabitlemeyi kaldır',
  'action.refresh': 'Yenile',
  'action.retry': 'Yeniden dene',
  'action.reload': 'Yeniden yükle',
  'action.dismiss': 'Kapat',
  'action.keepPins': 'Sabitlemeleri koru',
  'action.deletePins': 'Sabitlemeleri sil',
  'action.cancelUnpin': 'İptal',
  'action.confirmUnpin': 'Sabitlemeyi kaldır',
  'action.reorder': 'Yeniden sırala',

  // Confirmation before deleting pins a manual Refresh could not find
  'dialog.pruneTitle': 'Sabitlenen hedefler bulunamadı ({count})',
  'dialog.pruneBody': 'Yenileme sırasında kayıtlı bu oturumlar veya terminaller Orca’da bulunamadı. Silme işlemi yalnızca kayıtlı sabitlemeleri kaldırır; Orca’da hiçbir şeyi kapatmaz veya değiştirmez. Bir sunucu veya çalışma alanı yalnızca geçici olarak kullanılamıyorsa sabitlemeleri koruyun ve daha sonra yeniden yenileyin.',

  // Confirmation before manually unpinning a saved pin
  'dialog.unpinTitle': 'Bu hedefin sabitlemesi kaldırılsın mı?',
  'dialog.unpinBody': 'Bu kayıtlı sabitleme Genel Sabitlemeler listesinden kaldırılsın mı? Bu işlem yalnızca kayıtlı kısayolu kaldırır; asıl oturumu veya terminali kapatmaz veya değiştirmez.',

  // Accessible labels with target context
  'aria.refreshPins': 'Sabitlenen hedefleri yenile',
  'aria.reloadPins': 'Kayıtlı sabitlemeleri yeniden yükle',
  'aria.selectWorkspace': 'Sabitlenebilecek hedeflere göz atmak için bir çalışma alanı seçin',
  'aria.selectCandidate': '{workspace} çalışma alanından sabitlenecek etkin bir oturum veya terminal seçin',
  'aria.pinSelected': '{workspace} içindeki {label} öğesini sabitle',
  'aria.pinSelectedGeneric': 'Seçili hedefi sabitle',
  'aria.quickPinTarget': '{workspace} içindeki {kind} {label} öğesini sabitle',
  'aria.jumpTarget': '{workspace} içindeki {kind} {label} öğesine git',
  'aria.unpinTarget': '{workspace} içindeki {kind} {label} öğesinin sabitlemesini kaldır',
  'aria.confirmUnpin': '{workspace} içindeki {kind} {label} öğesinin sabitlemesini kaldırmayı onayla',
  'aria.cancelUnpin': '{workspace} içindeki {kind} {label} öğesinin sabitlemesini kaldırmaktan vazgeç',
  'aria.expandSection': '“{section}” bölümünü genişlet',
  'aria.collapseSection': '“{section}” bölümünü daralt',
  'aria.retryAction': '“{action}” işlemini yeniden dene',
  'aria.previousPage': '“{section}” bölümünün önceki sayfasını göster',
  'aria.nextPage': '“{section}” bölümünün sonraki sayfasını göster',
  'aria.dismissNotice': 'Bildirimi kapat',

  // Target kinds, badges & context formatting
  'kind.session': 'Oturum',
  'kind.terminal': 'Terminal',
  'badge.terminalOnly': 'Yalnızca terminal',
  'badge.alreadyPinned': 'Sabitlendi',
  'context.workspaceHost': '{workspace} · {host}',
  'context.projectWorkspace': '{project} / {workspace}',
  'context.kindAndWorkspace': '{kind} · {workspace}',
  'context.harnessKind': '{harness} · {kind}',
  'context.withDisambiguator': '{label} ({id})',

  // Availability & agent activity states
  'availability.available': 'Kullanılabilir',
  'availability.unavailable': 'Kullanılamıyor',
  'availability.unverified': 'Doğrulanmadı',
  'agentState.working': 'Çalışıyor',
  'agentState.blocked': 'Engellendi',
  'agentState.waiting': 'Bekliyor',
  'agentState.done': 'Tamamlandı',

  // Empty states
  'empty.pinsTitle': 'Henüz sabitleme yok',
  'empty.pinsDescription': 'Tek tıklamayla geri dönmek için herhangi bir çalışma alanındaki etkin ajan oturumlarını veya terminal bölmelerini sabitleyin.',
  'empty.noWorkspaces': 'Şu anda göz atılabilecek çalışma alanı yok.',
  'empty.noFocusedWorkspace': 'Şu anda odaklanılmış bir çalışma alanı yok. Hedef sabitlemek için aşağıdan tüm çalışma alanlarına göz atın.',
  'empty.noCandidates': '{workspace} içinde etkin oturum veya terminal bölmesi bulunamadı.',
  'empty.allPinned': '{workspace} içindeki tüm etkin hedefler zaten sabitlenmiş.',
  'empty.selectWorkspacePrompt': 'Etkin oturumları ve terminal bölmelerini görmek için bir çalışma alanı seçin.',

  // Loading & pending states
  'loading.initial': 'Kayıtlı sabitlemeler yükleniyor…',
  'loading.refreshing': 'Kullanılabilirlik yenileniyor…',
  'loading.workspaces': 'Çalışma alanları yükleniyor…',
  'loading.focused': 'Mevcut çalışma alanının hedefleri yükleniyor…',
  'loading.candidates': '{workspace} içindeki etkin hedefler yükleniyor…',
  'pending.pinning': '{label} sabitleniyor…',
  'pending.focusing': '{label} öğesine gidiliyor…',
  'pending.unpinning': '{label} kaldırılıyor…',

  // Partial discovery & truncation banners
  'notice.truncatedWorkspaces': 'Orca sonucu kısalttığı için çalışma alanlarının yalnızca bir kısmı gösteriliyor. Yeniden denetlemek için yenileyin.',
  'notice.truncatedCandidates': 'Orca sonucu kısalttığı için {workspace} içindeki hedeflerin yalnızca bir kısmı gösteriliyor. Yalnızca doğrulanmış hedefler sunulur.',
  'notice.truncatedPins': 'Orca çalışma alanı veya terminal listesini kısalttığı için doğrulanmamış sabitlemeler onaylanamadı.',
  'notice.sessionsUnsupported': 'Çalışma alanına göre oturum bulmak için daha yeni bir Orca sürümü gerekir. Doğrulanmış terminal bölmeleri kullanılmaya devam edebilir.',
  'notice.focusUnsupported': 'Bu Orca ortamında terminal bölmelerine gidilemiyor.',
  'notice.partialDiscovery': 'Etkin hedeflerin bir kısmı bulunamadı. Kayıtlı sabitlemeler görünmeye devam eder; yeniden denetlemek için yenileyebilirsiniz.',

  // Recovery & status notices
  'notice.pinAdded': '{label} sabitlendi.',
  'notice.alreadyPinned': '{label} zaten sabitlenmiş.',
  'notice.pinRemoved': '{label} öğesinin sabitlemesi kaldırıldı.',
  'notice.pinReordered': '{label}, {total} öğe arasında {position}. sıraya taşındı.',
  'notice.reorderStale': 'Yeniden sıralama tamamlanmadan kayıtlı sabitlemeler değişti. Yenileyip yeniden deneyin.',
  'notice.pinsDeleted': 'Bulunamayan sabitlemeler silindi ({count}).',
  'notice.pruneStale': 'Yenilemeden sonra kayıtlı sabitlemeler değiştiği için hiçbir şey silinmedi. Yeniden denetlemek için yenileyin.',
  'notice.focusNotConfirmed': 'Orca {label} öğesine geçmedi. Sabitleme hâlâ kayıtlı; yeniden deneyebilirsiniz.',
  'notice.unavailablePin': 'Bu hedef şu anda kullanılamadığı için hedefe gidilemiyor. Yeniden denetlemek için yenileyin veya kaydı silmek için sabitlemeyi kaldırın.',
  'notice.unverifiedPin': 'Bu hedef son arama sonucunda doğrulanamadı. Yenileme hedefi doğrulayana kadar hedefe gidilemez. İsterseniz sabitlemeyi kaldırabilirsiniz.',
  'notice.storageReadOnly': 'Kayıtlı sabitleme verileri doğrulanamadı. Yeniden yükleme başarılı olana kadar düzenleme devre dışıdır.',
  'notice.safeUnpinGuidance': 'Sabitlemeyi kaldırmak yalnızca bu kayıtlı kısayolu siler; asıl oturumu veya terminali kapatmaz veya değiştirmez.',
  'notice.operationFailed': '“{operation}” işlemi başarısız oldu: {reason}',

  // Pagination & long-list navigation
  'pagination.previous': 'Önceki',
  'pagination.next': 'Sonraki',
  'pagination.indicator': 'Sayfa {page} / {total}',
  'pagination.showingRange': '{total} öğeden {start}–{end} arası gösteriliyor',

  // Stable PinReasonCode explanations
  'reason.invalid_params': 'Hedef bilgileri geçersiz olduğu için bu istek işlenemedi. Listeyi yenileyip yeniden deneyin.',
  'reason.not_saved': 'Bu hedef artık kayıtlı sabitlemeleriniz arasında değil. Güncel sabitlemelerinizi görmek için listeyi yenileyin.',
  'reason.not_found': 'Bu hedef artık çalışmıyor. Yeniden denetlemek için yenileyin veya sabitlemeyi kaldırın.',
  'reason.workspace_missing': 'Bu sabitlemenin çalışma alanı şu anda Orca’da kullanılamıyor. Çalışma alanını yeniden açıp yenileyin veya sabitlemeyi kaldırın.',
  'reason.no_live_terminal': 'Bu oturumun şu anda odaklanılabilecek etkin bir terminal bölmesi yok. Oturum yeniden bağlandıktan sonra yenileyin veya sabitlemeyi kaldırın.',
  'reason.ambiguous_target': 'Bu sabitlemeyle birden fazla etkin hedef eşleşti; Orca yanlış bölmeye geçmemek için hedefe gitmedi. Yeniden denetlemek için yenileyin veya sabitlemeyi kaldırın.',
  'reason.truncated_lookup': 'Orca, çalışma alanı veya terminal listesinin yalnızca bir kısmını döndürdüğü için bu hedef doğrulanamadı. Yeniden denemek için yenileyin.',
  'reason.sessions_unsupported': 'Bu Orca sürümü başka bir çalışma alanının ajan oturumlarını listeleyemiyor. Doğrulanmış terminal bölmelerini sabitlemeye ve onlara gitmeye devam edebilirsiniz.',
  'reason.focus_unsupported': 'Bu Orca ortamında terminal bölmelerine gitme desteklenmiyor.',
  'reason.focus_not_confirmed': 'Orca bu bölmeye geçildiğini doğrulamadı. Sabitlemeniz korundu; yeniden gitmeyi deneyin.',
  'reason.permission_denied': 'Global Pins eklentisinin bu işlemi tamamlama izni yok. Orca’da eklenti izinlerini gözden geçirip yeniden deneyin.',
  'reason.timeout': 'Orca’nın yanıt vermesi çok uzun sürdü. Yeniden deneyin.',
  'reason.rate_limited': 'Orca’ya çok fazla istek gönderildi. Biraz bekleyip yeniden deneyin.',
  'reason.host_unavailable': 'Orca şu anda hedef sunucuya ulaşamıyor. Sunucu bağlandığında yenileyin.',
  'reason.corrupt_storage': 'Kayıtlı sabitleme verileri düzgün okunamadı. Verilerinizi korumak için düzenleme devre dışı; okumayı yeniden denemek için yeniden yükleyin.',
  'reason.unsupported_version': 'Kayıtlı sabitleme verileri daha yeni bir Global Pins sürümüyle oluşturulmuş. Eklentiyi güncelleyene veya verileri yeniden yükleyene kadar düzenleme devre dışıdır.',
  'reason.size_limit_exceeded': 'Sabitleme listesi Orca’nın depolama sınırına ulaştı. Yeni bir öğe eklemeden önce mevcut bir sabitlemeyi kaldırın.',
  'reason.cancelled': 'İşlem tamamlanmadan iptal edildi. Hâlâ çalıştırmak istiyorsanız yeniden deneyin.',
  'reason.action_failed': 'Bu işlem tamamlanırken bir sorun oluştu. Yeniden deneyin veya listeyi yenileyin.'
}
