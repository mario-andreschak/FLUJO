import type { MessageRow } from '../schema';

/** Undo after a delete, and the list of recently deleted things. Locale order: en, es, de, fr, it, pt, zh. */
export const trashMessageRows = {
  'trash.more': ['More options', 'Más opciones', 'Weitere Optionen', 'Plus d’options', 'Altre opzioni', 'Mais opções', '更多选项'],
  'trash.recentlyDeleted': ['Recently deleted', 'Eliminados recientemente', 'Kürzlich gelöscht', 'Supprimés récemment', 'Eliminati di recente', 'Excluídos recentemente', '最近删除'],
  'trash.none': ['Nothing was deleted recently.', 'No se eliminó nada recientemente.', 'Vor Kurzem wurde nichts gelöscht.', 'Aucun élément n’a été supprimé récemment.', 'Nessun elemento è stato eliminato di recente.', 'Nada foi excluído recentemente.', '最近没有删除任何内容。'],
  'trash.keptUntil': ['Kept until {date}', 'Se conserva hasta el {date}', 'Wird bis {date} aufbewahrt', 'Conservé jusqu’au {date}', 'Conservato fino al {date}', 'Mantido até {date}', '保留至 {date}'],
  'trash.labelAndMore': ['{name} and {count} more', '{name} y {count} más', '{name} und {count} weitere', '{name} et {count} de plus', '{name} e altri {count}', '{name} e mais {count}', '{name} 等另外 {count} 项'],
  'trash.restore': ['Restore', 'Restaurar', 'Wiederherstellen', 'Restaurer', 'Ripristina', 'Restaurar', '恢复'],
  'trash.deleteForGood': ['Delete for good', 'Eliminar para siempre', 'Endgültig löschen', 'Supprimer définitivement', 'Elimina per sempre', 'Excluir para sempre', '彻底删除'],
  'trash.loadFailed': ['Could not load the deleted items.', 'No se pudieron cargar los elementos eliminados.', 'Gelöschte Elemente konnten nicht geladen werden.', 'Impossible de charger les éléments supprimés.', 'Impossibile caricare gli elementi eliminati.', 'Não foi possível carregar os itens excluídos.', '无法加载已删除的项目。'],
  'trash.restoreFailed': ['Could not restore this item.', 'No se pudo restaurar este elemento.', 'Dieses Element konnte nicht wiederhergestellt werden.', 'Impossible de restaurer cet élément.', 'Impossibile ripristinare questo elemento.', 'Não foi possível restaurar este item.', '无法恢复此项目。'],
  'trash.deleteFailed': ['Could not delete this item.', 'No se pudo eliminar este elemento.', 'Dieses Element konnte nicht gelöscht werden.', 'Impossible de supprimer cet élément.', 'Impossibile eliminare questo elemento.', 'Não foi possível excluir este item.', '无法删除此项目。'],
  'trash.deleted': ['Deleted.', 'Eliminado.', 'Gelöscht.', 'Supprimé.', 'Eliminato.', 'Excluído.', '已删除。'],
  'trash.runningCopies.one': ['1 running chat keeps its copy.', '1 chat en curso conserva su copia.', '1 laufender Chat behält seine Kopie.', '1 discussion en cours conserve sa copie.', '1 chat in corso conserva la sua copia.', '1 conversa em andamento mantém sua cópia.', '1 个正在运行的聊天保留其副本。'],
  'trash.runningCopies.other': ['{count} running chats keep their copy.', '{count} chats en curso conservan su copia.', '{count} laufende Chats behalten ihre Kopie.', '{count} discussions en cours conservent leur copie.', '{count} chat in corso conservano la loro copia.', '{count} conversas em andamento mantêm sua cópia.', '{count} 个正在运行的聊天保留其副本。'],
  'trash.standIn.one': ['{name} answers in 1 agent instead.', '{name} responde en su lugar en 1 agente.', 'In 1 Agent antwortet jetzt {name}.', '{name} répond à sa place dans 1 agent.', '{name} risponde al suo posto in 1 agente.', '{name} responde no lugar dela em 1 agente.', '{name} 将在 1 个智能体中代为回答。'],
  'trash.standIn.other': ['{name} answers in {count} agents instead.', '{name} responde en su lugar en {count} agentes.', 'In {count} Agenten antwortet jetzt {name}.', '{name} répond à sa place dans {count} agents.', '{name} risponde al suo posto in {count} agenti.', '{name} responde no lugar dela em {count} agentes.', '{name} 将在 {count} 个智能体中代为回答。'],
  'trash.restingAutomations.one': ['1 automation is paused until it is back.', '1 automatización queda en pausa hasta que vuelva.', '1 Automation pausiert, bis er zurück ist.', '1 automatisation est en pause jusqu’à son retour.', '1 automazione è in pausa finché non torna.', '1 automação fica em pausa até ele voltar.', '1 个自动化已暂停，直到它恢复。'],
  'trash.restingAutomations.other': ['{count} automations are paused until it is back.', '{count} automatizaciones quedan en pausa hasta que vuelva.', '{count} Automationen pausieren, bis er zurück ist.', '{count} automatisations sont en pause jusqu’à son retour.', '{count} automazioni sono in pausa finché non torna.', '{count} automações ficam em pausa até ele voltar.', '{count} 个自动化已暂停，直到它恢复。'],
  'trash.needsReplacement.one': ['{names} needs a replacement.', '{names} necesita un reemplazo.', '{names} braucht einen Ersatz.', '{names} a besoin d’un remplacement.', '{names} richiede un sostituto.', '{names} precisa de uma substituição.', '{names} 需要替代项。'],
  'trash.needsReplacement.other': ['{names} need a replacement.', '{names} necesitan un reemplazo.', '{names} brauchen einen Ersatz.', '{names} ont besoin d’un remplacement.', '{names} richiedono un sostituto.', '{names} precisam de uma substituição.', '{names} 需要替代项。'],
  'trash.others': ['{count} more', '{count} más', '{count} weitere', '{count} de plus', 'altri {count}', 'mais {count}', '另外 {count} 项'],
} satisfies Record<string, MessageRow>;

export default trashMessageRows;
