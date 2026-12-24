'use client';

import { useCallback, useId, useImperativeHandle, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { visuallyHidden } from '@mui/utils';
import type { SlashCommandSpec } from '@/frontend/components/Chat/slashCommands';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { SendMessage } from '@/shared/types/chatPage';
import { NEW_CHAT, waitingMessages, withUploads, type DraftFile } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { Alongside, type AlongsidePart } from './Alongside';
import { AnswererChooser, FolderChooser, LevelChooser } from './choosers';
import { BoxText } from './BoxText';
import { freeName, isHigherThan, searchAt, writeFound, type Search } from './writing';
import { Files } from './Files';
import { filesOf, isPastedText, useDroppedFiles, type GivenFiles } from './givenFiles';
import { completeSetup, rememberSetup } from './newChatSetup';
import { Notes } from './Notes';
import { optionId } from './OptionList';
import { PlusMenu, type Beginning } from './PlusMenu';
import { SendButton, WhenChoice } from './SendButton';
import { SkillChips } from './SkillChips';
import { Suggestions } from './Suggestions';
import { useAlongside } from './useAlongside';
import { useBoxSetup } from './useBoxSetup';
import { isTouchDevice, useBoxText } from './useBoxText';
import { useCommands } from './useCommands';
import type { Mentionable } from './useMentions';
import { useOptionKeys } from './useOptionKeys';
import { useRecorder } from './useRecorder';
import { useSkills, type Skill } from './useSkills';
import { useSuggestions } from './useSuggestions';
import { Voice } from './Voice';
import { WaitingMessages } from './WaitingMessages';
import styles from './MessageBox.module.css';

export interface MessageBoxHandle {
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
}

export interface MessageBoxProps {
  ref?: Ref<MessageBoxHandle>;
  /** Missing while there is no chat yet: the first message makes it. */
  chatId?: string;
  onStarted?: (chatId: string) => void;
  onNewChat?: () => void;
  /** Somebody sends and no AI is chosen. Without it the box asks who answers. */
  onNoAnswerer?: () => void;
  onOpenDetails?: (part: AlongsidePart) => void;
}

const commandAtTheStart = /^\/(goal|ultrateam|ultracode)\s+/;

/** Where the person writes. It is never locked: not while the agent works, not while the chat loads, not offline. */
export function MessageBox({ ref, chatId, onStarted, onNewChat, onNoAnswerer, onOpenDetails }: MessageBoxProps) {
  const { t, tp } = useI18n();
  const store = useChatActions();
  const listId = useId();
  const box = chatId ?? NEW_CHAT;
  const chat = useChatStore(state => chatId === undefined ? undefined : state.chats.get(chatId));
  const uploads = useChatStore(state => state.uploads);
  const { text, draft, cursor, focus, write, insert, room, fieldProps } = useBoxText(box);
  const { setup, choose } = useBoxSetup(chatId);
  const skills = useSkills(chatId);
  const { facts, readAgain } = useAlongside(chatId, chat?.run?.id);
  const [chooser, setChooser] = useState<'answerer' | 'folder' | 'level'>();
  const [when, setWhen] = useState<SendMessage['when']>('now');
  const [remark, setRemark] = useState<TranslationKey>();
  const [announcement, announce] = useState('');

  const files = draft?.files ?? [];
  const isWorking = chat?.run !== undefined;
  const isEmpty = !text.trim() && !files.length;
  const troubles = files.flatMap(({ id, name }) => {
    const problem = uploads.get(id)?.problem;
    return problem ? [`${name}: ${t(problem.key as TranslationKey)}`] : [];
  }).join(' ');
  const waiting = chat ? waitingMessages(chat).map(message => withUploads(message, uploads)) : [];

  const deliver = useCallback((words: string): string | undefined => {
    const { drafts, chats } = store.getState();
    const { mentions, files: written, skills: chosen } = drafts.get(box) ?? {};
    const message = { text: words, mentions, files: written?.length ? written : undefined, skills: chosen };
    if (chatId !== undefined) {
      store.send(chatId, { ...message, when: chats.get(chatId)?.run ? when : 'now' });
      setWhen('now');
      return chatId;
    }
    const complete = completeSetup(setup ?? {});
    if (!complete) {
      if (onNoAnswerer) onNoAnswerer();
      else setChooser('answerer');
      return undefined;
    }
    const started = store.startChat({ ...message, setup: complete });
    rememberSetup(complete);
    onStarted?.(started);
    return started;
  }, [store, box, chatId, when, setup, onNoAnswerer, onStarted]);

  const commands = useCommands({ box, chatId, setup, onSend: deliver, onNewChat, onChanged: readAgain });

  const send = async () => {
    const written = store.getState().drafts.get(box);
    if (!written?.text.trim() && !written?.files.length) return;
    setRemark(undefined);
    commands.dismissNote();
    if (!isTouchDevice()) focus();
    const found = commands.find(written.text);
    if (!found) {
      deliver(commands.asText(written.text).trim());
      return;
    }
    store.changeDraft(box, { text: '' });
    if (await commands.run(found.command, found.args, written.mentions)) return;
    if (!store.getState().drafts.get(box)?.text) store.changeDraft(box, { text: written.text, mentions: written.mentions });
  };

  const addFiles = ({ files: added, hasFolder }: GivenFiles) => {
    setRemark(hasFolder ? 'chat.box.foldersNotTaken' : undefined);
    if (!added.length) return;
    store.addDraftFiles(box, added);
    announce(tp('chat.box.filesAdded', added.length));
  };
  const isDropping = useDroppedFiles(given => {
    addFiles(given);
    focus();
  });
  const nameOfPastedText = `${t('chat.box.pastedText')}.txt`;
  const paste = (event: ClipboardEvent) => {
    const data = event.clipboardData;
    const words = data.getData('text/plain');
    if (!isPastedText(data)) addFiles(filesOf(data));
    else if (isHigherThan(words, room())) {
      addFiles({ files: [new File([words], nameOfPastedText, { type: 'text/plain' })], hasFolder: false });
    } else return;
    event.preventDefault();
  };
  const putIntoText = async (file: DraftFile) => {
    const bytes = await store.readDraftFile(file.id);
    if (!bytes) return;
    insert(await bytes.text());
    store.removeDraftFile(box, file.id);
  };

  const recorder = useRecorder({
    onText: insert,
    onSound: file => addFiles({ files: [file], hasFolder: false }),
    onRemark: setRemark,
  });

  const begin = (beginning: Beginning) => {
    if (beginning === '@') insert('@');
    else if (beginning === '/') write({ text: `/${text}`, cursor: 1 });
    else {
      const whole = `${beginning}${text.replace(commandAtTheStart, '')}`;
      write({ text: whole, cursor: whole.length });
    }
  };
  const withoutSearch = ({ query }: Search) => ({ text: text.slice(1 + query.length).trimStart(), cursor: 0 });
  const pickCommand = (command: SlashCommandSpec, search: Search) => {
    if (command.acceptsArgs) {
      write(writeFound(text, search, `/${command.name}`));
      return;
    }
    write(withoutSearch(search));
    void commands.run(command, '');
  };
  const pickSkill = (skill: Skill, search: Search) => {
    write(withoutSearch(search), { skills: [...new Set([...draft?.skills ?? [], skill.key])] });
  };
  const pickMention = ({ kind, id, name, words }: Mentionable, search: Search) => {
    const mentions = draft?.mentions ?? {};
    const free = freeName(name, words, mentions);
    write(writeFound(text, search, `@${free}`), { mentions: { ...mentions, [free]: words } });
    if (kind !== 'app' || setup?.answerer?.kind !== 'ai') return;
    const { apps = [] } = setup;
    if (!apps.some(app => app.server === id)) choose({ apps: [...apps, { server: id }] });
  };

  const suggestions = useSuggestions({
    search: cursor === undefined ? undefined : searchAt(text, cursor, draft?.mentions),
    folder: setup?.folder?.path,
    commands,
    skills,
    onCommand: pickCommand,
    onSkill: pickSkill,
    onMention: pickMention,
    onChooseFolder: () => setChooser('folder'),
  });
  const { index, mark, onKey } = useOptionKeys(suggestions.options);

  const press = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestions.isOpen) {
      const isEnter = event.key === 'Enter' && !event.shiftKey;
      if (event.key === 'Escape' || (isEnter && !suggestions.options.length)) {
        event.preventDefault();
        suggestions.close();
        return;
      }
      if (onKey(event)) return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    if (isTouchDevice() && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) void send();
  };

  useImperativeHandle(ref, () => ({ focus, send: () => void send() }));

  const place = (name: NonNullable<typeof chooser>) => ({
    open: chooser === name,
    onOpen: () => setChooser(name),
    onClose: () => {
      setChooser(undefined);
      focus();
    },
  });
  const chooseFrom = (next: Parameters<typeof choose>[0]) => {
    choose(next);
    setChooser(undefined);
    focus();
  };

  return (
    <div className={styles.dock} data-new={chatId === undefined || undefined}>
      <Notes
        box={box}
        messageIds={chat?.outbox.map(message => message.clientId) ?? []}
        note={remark ? {
          title: t(remark),
          isBad: remark === 'chat.box.noMicrophone',
          link: remark === 'chat.box.noSpeechAi' ? { text: t('nav.settings'), href: '/settings' } : undefined,
        } : commands.note && {
          ...commands.note,
          isBad: commands.note.tone === 'error',
        }}
        onCloseNote={() => {
          setRemark(undefined);
          commands.dismissNote();
          focus();
        }}
      />
      {facts && <Alongside facts={facts} onOpen={onOpenDetails} />}
      {chatId !== undefined && <WaitingMessages chatId={chatId} messages={waiting} onGone={focus} />}
      <div className={styles.box} data-dropping={isDropping || undefined}>
        {suggestions.isOpen && (
          <Suggestions
            id={listId}
            options={suggestions.options}
            marked={index}
            onMark={mark}
            isSearching={suggestions.isSearching}
          />
        )}
        <Files box={box} files={files} nameOfPastedText={nameOfPastedText} onIntoText={file => void putIntoText(file)} onRemoved={focus} />
        <SkillChips
          skills={skills.filter(skill => draft?.skills?.includes(skill.key))}
          onRemove={key => {
            store.changeDraft(box, { skills: draft?.skills?.filter(one => one !== key) });
            focus();
          }}
        />
        <BoxText
          {...fieldProps}
          aria-label={t('chat.box.message')}
          aria-autocomplete="list"
          aria-controls={suggestions.isOpen ? listId : undefined}
          aria-activedescendant={suggestions.isOpen && suggestions.options.length ? optionId(listId, index) : undefined}
          placeholder={t(isWorking ? 'chat.box.placeholderWorking' : 'chat.box.placeholder')}
          onKeyDown={press}
          onPaste={paste}
        />
        <div className={styles.tools}>
          <PlusMenu
            onFiles={added => {
              addFiles({ files: added, hasFolder: false });
              focus();
            }}
            onBegin={begin}
            onFolder={() => setChooser('folder')}
            onLevel={() => setChooser('level')}
            onClosed={focus}
          />
          {setup && (
            <>
              <AnswererChooser {...place('answerer')} answerer={setup.answerer} onChoose={answerer => chooseFrom({ answerer })} />
              <FolderChooser
                {...place('folder')}
                className={styles.onlyWide}
                folder={setup.folder}
                onChoose={folder => chooseFrom({ folder })}
              />
              <LevelChooser
                {...place('level')}
                className={styles.onlyWide}
                level={setup.level ?? 'matters'}
                onChoose={level => chooseFrom({ level })}
              />
            </>
          )}
          <span className={styles.space} />
          {isWorking && !isEmpty && recorder.state === 'idle' && <WhenChoice when={when} onChoose={setWhen} onClosed={focus} />}
          <Voice recorder={recorder} />
          <SendButton
            stops={isWorking && isEmpty}
            isStopping={chat?.stopping ?? false}
            isEmpty={isEmpty}
            onSend={() => void send()}
            onStop={() => { if (chatId !== undefined) void store.stopChat(chatId); }}
          />
        </div>
        {isDropping && <div className={styles.dropHere} aria-hidden="true">{t('chat.box.dropHere')}</div>}
      </div>
      <div role="status" style={visuallyHidden}>{troubles || announcement}</div>
    </div>
  );
}
