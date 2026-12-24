import type { MessageRow } from '../schema';

/** Named values such as keys and addresses, wherever they are edited. */
export const valuesMessageRows = {
  'values.newOne': ['New value', 'Valor nuevo', 'Neuer Wert', 'Nouvelle valeur', 'Nuovo valore', 'Novo valor', '新值'],
  'values.name': ['Name', 'Nombre', 'Name', 'Nom', 'Nome', 'Nome', '名称'],
  'values.value': ['Value', 'Valor', 'Wert', 'Valeur', 'Valore', 'Valor', '值'],
  'values.nameNeeded': ['This value needs a name.', 'Este valor necesita un nombre.', 'Dieser Wert braucht einen Namen.', 'Cette valeur a besoin d’un nom.', 'Questo valore ha bisogno di un nome.', 'Este valor precisa de um nome.', '此值需要名称。'],
  'values.duplicateName': ['This name is there twice.', 'Este nombre aparece dos veces.', 'Diesen Namen gibt es zweimal.', 'Ce nom existe deux fois.', 'Questo nome compare due volte.', 'Este nome aparece duas vezes.', '此名称重复。'],
  'values.invalidName': [
    'Only letters without accents, digits and some signs such as _ fit here.', 'Aquí solo valen letras sin acentos, cifras y algunos signos como _.',
    'Hier passen nur Buchstaben ohne Umlaute, Ziffern und einige Zeichen wie _.', 'Seuls les lettres sans accent, les chiffres et quelques signes comme _ conviennent ici.',
    'Qui vanno bene solo lettere senza accenti, cifre e alcuni segni come _.', 'Aqui só valem letras sem acento, números e alguns sinais como _.', '这里只能使用不带重音的字母、数字和 _ 等少数符号。',
  ],
  'values.typeAgain': [
    'Type it again to make it readable. The stored one stays hidden.', 'Escríbelo de nuevo para que se pueda leer. El guardado sigue oculto.', 'Gib ihn noch einmal ein, damit er lesbar wird. Der gespeicherte bleibt verborgen.',
    'Saisissez-la à nouveau pour la rendre lisible. Celle qui est enregistrée reste cachée.', 'Scrivilo di nuovo per renderlo leggibile. Quello salvato resta nascosto.', 'Digite de novo para que fique legível. O valor salvo continua oculto.', '请重新输入才能显示。已保存的值仍会隐藏。',
  ],
  'values.needed': ['The app needs this.', 'La app necesita esto.', 'Die App braucht das.', 'L’application en a besoin.', 'L’app ne ha bisogno.', 'O app precisa disto.', '应用需要此项。'],
  'values.more': ['More for {name}', 'Más para {name}', 'Mehr für {name}', 'Plus pour {name}', 'Altro per {name}', 'Mais para {name}', '{name} 的更多操作'],
  'values.shared': ['Shared value {name}', 'Valor compartido {name}', 'Gemeinsamer Wert {name}', 'Valeur partagée {name}', 'Valore condiviso {name}', 'Valor compartilhado {name}', '共享值 {name}'],
  'values.typeOne': ['Type a value', 'Escribir un valor', 'Einen Wert eingeben', 'Saisir une valeur', 'Scrivi un valore', 'Digitar um valor', '输入一个值'],
  'values.showOpenly': ['Show it openly', 'Mostrar el valor', 'Offen anzeigen', 'Afficher en clair', 'Mostra in chiaro', 'Mostrar o valor', '明文显示'],
  'values.keepSecret': ['Keep it secret', 'Mantener en secreto', 'Geheim halten', 'Garder secret', 'Tieni segreto', 'Manter em segredo', '保密'],
  'values.rename': ['Rename', 'Cambiar nombre', 'Umbenennen', 'Renommer', 'Rinomina', 'Renomear', '重命名'],
  'values.useShared': ['Use the shared value {name}', 'Usar el valor compartido {name}', 'Gemeinsamen Wert {name} benutzen', 'Utiliser la valeur partagée {name}', 'Usa il valore condiviso {name}', 'Usar o valor compartilhado {name}', '使用共享值 {name}'],
  'values.remove': ['Remove', 'Quitar', 'Entfernen', 'Retirer', 'Rimuovi', 'Remover', '移除'],
  'values.add': ['Add a value', 'Añadir un valor', 'Wert hinzufügen', 'Ajouter une valeur', 'Aggiungi un valore', 'Adicionar um valor', '添加值'],
  'values.addHeader': ['Add a header', 'Añadir una cabecera', 'Header hinzufügen', 'Ajouter un en-tête', 'Aggiungi un header', 'Adicionar um cabeçalho', '添加请求头'],
  'values.save': ['Save', 'Guardar', 'Speichern', 'Enregistrer', 'Salva', 'Salvar', '保存'],
  'pathField.choose': ['Choose…', 'Elegir…', 'Auswählen…', 'Choisir…', 'Scegli…', 'Escolher…', '选择…'],
  'pathField.close': ['Close the choice', 'Cerrar la selección', 'Auswahl schließen', 'Fermer le choix', 'Chiudi la scelta', 'Fechar a escolha', '关闭选择'],
} as const satisfies Record<string, MessageRow>;
