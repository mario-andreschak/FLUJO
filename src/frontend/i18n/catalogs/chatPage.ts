import type { MessageRow } from '../schema';

/** The page of one chat. Order: en, es, de, fr, it, pt, zh. */
export const chatPageMessageRows = {
  'chat.head.setup': ['Setup', 'Configuración', 'Einrichtung', 'Configuration', 'Impostazioni', 'Configuração', '设置'],
  'chat.head.export': ['Export', 'Exportar', 'Exportieren', 'Exporter', 'Esporta', 'Exportar', '导出'],
  'chat.head.notExported': ['The chat could not be read completely, so no file was made. Try again.', 'No se pudo leer el chat completo, así que no se creó ningún archivo. Inténtalo de nuevo.', 'Der Chat konnte nicht ganz gelesen werden, deshalb wurde keine Datei erstellt. Versuche es noch einmal.', 'Le chat n’a pas pu être lu en entier, aucun fichier n’a donc été créé. Réessayez.', 'Non è stato possibile leggere tutta la chat, quindi non è stato creato alcun file. Riprova.', 'Não foi possível ler o chat inteiro, por isso nenhum arquivo foi criado. Tente de novo.', '无法完整读取此聊天，因此没有生成文件。请重试。'],
  'chat.head.branchOf': ['Began in “{name}”', 'Empezó en «{name}»', 'Begann in „{name}“', 'Commencé dans « {name} »', 'Iniziata in «{name}»', 'Começou em “{name}”', '始于“{name}”'],
  'chat.head.askedBy': ['Asked by {name}', 'Pedido por {name}', 'Beauftragt von {name}', 'Demandé par {name}', 'Richiesto da {name}', 'Pedido por {name}', '由“{name}”发起'],
  'chat.page.noneConnected': ['No chats are connected yet. When an agent calls helpers, their chats belong to it.', 'Todavía no hay chats conectados. Cuando un agente llama a ayudantes, sus chats quedan unidos al suyo.', 'Noch sind keine Chats verbunden. Wenn ein Agent Helfer ruft, gehören deren Chats zu seinem.', 'Aucun chat n’est encore lié. Quand un agent appelle des assistants, leurs chats sont liés au sien.', 'Non ci sono ancora chat collegate. Quando un agente chiama aiutanti, le loro chat restano unite alla sua.', 'Ainda não há chats conectados. Quando um agente chama ajudantes, os chats deles ficam ligados ao dele.', '目前还没有关联的聊天。当智能体调用助手时，助手的聊天会与它关联。'],
} satisfies Record<string, MessageRow>;
