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
  'trash.undo': ['Undo', 'Deshacer', 'Rückgängig', 'Annuler', 'Annulla', 'Desfazer', '撤销'],
  'trash.deleted': ['Deleted.', 'Eliminado.', 'Gelöscht.', 'Supprimé.', 'Eliminato.', 'Excluído.', '已删除。'],
} satisfies Record<string, MessageRow>;

export default trashMessageRows;
