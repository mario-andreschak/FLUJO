import type { MessageRow } from '../schema';

export const trashMessageRows = {
  'trash.more': ['More options', 'Más opciones', 'Weitere Optionen', 'Plus d’options', 'Altre opzioni', 'Mais opções', '更多选项'],
  'trash.recentlyDeleted': ['Recently deleted', 'Eliminados recientemente', 'Kürzlich gelöscht', 'Supprimés récemment', 'Eliminati di recente', 'Excluídos recentemente', '最近删除'],
  'trash.none': ['Nothing was deleted recently.', 'No se eliminó nada recientemente.', 'Vor Kurzem wurde nichts gelöscht.', 'Aucun élément n’a été supprimé récemment.', 'Nessun elemento è stato eliminato di recente.', 'Nada foi excluído recentemente.', '最近没有删除任何内容。'],
  'trash.restore': ['Restore', 'Restaurar', 'Wiederherstellen', 'Restaurer', 'Ripristina', 'Restaurar', '恢复'],
  'trash.restored': ['Restored.', 'Restaurado.', 'Wiederhergestellt.', 'Restauré.', 'Ripristinato.', 'Restaurado.', '已恢复。'],
  'trash.restoreFailed': ['Could not restore this item.', 'No se pudo restaurar este elemento.', 'Dieses Element konnte nicht wiederhergestellt werden.', 'Impossible de restaurer cet élément.', 'Impossibile ripristinare questo elemento.', 'Não foi possível restaurar este item.', '无法恢复此项目。'],
  'trash.close': ['Close', 'Cerrar', 'Schließen', 'Fermer', 'Chiudi', 'Fechar', '关闭'],
  'trash.undo': ['Undo', 'Deshacer', 'Rückgängig', 'Annuler', 'Annulla', 'Desfazer', '撤销'],
  'trash.deleted': ['Deleted.', 'Eliminado.', 'Gelöscht.', 'Supprimé.', 'Eliminato.', 'Excluído.', '已删除。'],
  'trash.runningCopies.one': ['1 running chat keeps its copy.', '1 chat en curso conserva su copia.', '1 laufender Chat behält seine Kopie.', '1 discussion en cours conserve sa copie.', '1 chat in corso conserva la sua copia.', '1 conversa em andamento mantém sua cópia.', '1 个正在运行的聊天保留其副本。'],
  'trash.runningCopies.other': ['{count} running chats keep their copy.', '{count} chats en curso conservan su copia.', '{count} laufende Chats behalten ihre Kopie.', '{count} discussions en cours conservent leur copie.', '{count} chat in corso conservano la loro copia.', '{count} conversas em andamento mantêm sua cópia.', '{count} 个正在运行的聊天保留其副本。'],
  'trash.needsReplacement.one': ['1 place needs a replacement.', '1 lugar necesita un reemplazo.', '1 Stelle braucht einen Ersatz.', '1 élément a besoin d’un remplacement.', '1 elemento richiede un sostituto.', '1 lugar precisa de uma substituição.', '1 处需要替代项。'],
  'trash.needsReplacement.other': ['{count} places need a replacement.', '{count} lugares necesitan un reemplazo.', '{count} Stellen brauchen einen Ersatz.', '{count} éléments ont besoin d’un remplacement.', '{count} elementi richiedono un sostituto.', '{count} lugares precisam de uma substituição.', '{count} 处需要替代项。'],
} satisfies Record<string, MessageRow>;

export default trashMessageRows;
