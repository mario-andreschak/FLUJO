import type { MessageRow } from '../schema';

/** The page of one chat. Order: en, es, de, fr, it, pt, zh. */
export const chatPageMessageRows = {
  'chat.head.setup': ['Setup', 'Configuración', 'Einrichtung', 'Configuration', 'Impostazioni', 'Configuração', '设置'],
  'chat.head.export': ['Export', 'Exportar', 'Exportieren', 'Exporter', 'Esporta', 'Exportar', '导出'],
  'chat.head.notExported': ['The chat could not be read completely, so no file was made. Try again.', 'No se pudo leer el chat completo, así que no se creó ningún archivo. Inténtalo de nuevo.', 'Der Chat konnte nicht ganz gelesen werden, deshalb wurde keine Datei erstellt. Versuche es noch einmal.', 'La discussion n’a pas pu être lue en entier, aucun fichier n’a donc été créé. Réessayez.', 'Non è stato possibile leggere tutta la chat, quindi non è stato creato alcun file. Riprova.', 'Não foi possível ler o chat inteiro, por isso nenhum arquivo foi criado. Tente de novo.', '无法完整读取此聊天，因此没有生成文件。请重试。'],
  'chat.head.askedBy': ['Asked by {name}', 'Pedido por {name}', 'Gefragt von {name}', 'Demandé par {name}', 'Richiesto da {name}', 'Pedido por {name}', '由“{name}”发起'],
} satisfies Record<string, MessageRow>;
