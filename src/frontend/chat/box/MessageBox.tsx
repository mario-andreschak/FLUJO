'use client';

import { useId, useImperativeHandle, useState, type KeyboardEvent, type Ref } from 'react';
import { visuallyHidden } from '@mui/utils';
import { useKeyedState } from '@/frontend/components/Chat/hooks/useKeyedState';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { SendMessage } from '@/shared/types/chatPage';
import { NEW_CHAT } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { Alongside, type AlongsidePart } from './Alongside';
import { AnswererChooser, FolderChooser, LevelChooser } from './choosers';
import { BoxText } from './BoxText';
import { Files } from './Files';
import { completeSetup, rememberSetup } from '../store/newChatSetup';
import { Notes } from './Notes';
import { optionId } from './OptionList';
import { PlusMenu } from './PlusMenu';
import { SendButton, WhenChoice } from './SendButton';
import { SkillChips } from './SkillChips';
import { Suggestions } from './Suggestions';
import { useAddedFiles } from './useAddedFiles';
import { useAlongside } from './useAlongside';
import { useBoxSetup } from './useBoxSetup';
import { isTouchDevice, useBoxText } from './useBoxText';
import { useCommands } from './useCommands';
import { useOptionKeys } from './useOptionKeys';
import { usePicks } from './usePicks';
import { useRecorder } from './useRecorder';
import { useSkills } from './useSkills';
import { useSuggestions } from './useSuggestions';
import { Voice } from './Voice';
import { WaitingMessages } from './WaitingMessages';
import { searchAt } from './writing';
import above from './Above.module.css';
import styles from './MessageBox.module.css';

export interface MessageBoxHandle {
  /** Puts the cursor into the text, unless that brings up a keyboard over the page. */
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
  /** Brings a message that is not with the agent yet back into the box. */
  edit(messageId: string): void;
  takeBack(messageId: string): void;
}

export interface MessageBoxProps {
  ref?: Ref<MessageBoxHandle>;
  /** Missing while there is no chat yet: the first message makes it. */
  chatId?: string;
  /** This chat is there now. */
  onStarted?: (chatId: string) => void;
  /** The box of the new chat is wanted: by a command, or because the message that would have made this chat left it. */
  onNewChat?: () => void;
  /** Somebody sends and no AI is chosen. Without it the box asks who answers. */
  onNoAnswerer?: () => void;
  onOpenDetails?: (part: AlongsidePart) => void;
}

/** Where the person writes. It is never locked: not while the agent works, not while the chat loads, not offline. */
export function MessageBox({ ref, chatId, onStarted, onNewChat, onNoAnswerer, onOpenDetails }: MessageBoxProps) {
  const { t } = useI18n();
  const store = useChatActions();
  const listId = useId();
  const box = chatId ?? NEW_CHAT;
  const { run, isStopping } = useChatStore(({ chats }) => {
    const chat = chatId === undefined ? undefined : chats.get(chatId);
    return { run: chat?.run?.id, isStopping: chat?.stopping ?? false };
  });
  const boxText = useBoxText(box);
  const { text, draft, cursor, focus, comeBack, insert } = boxText;
  const files = draft?.files ?? [];
  const problems = useChatStore(({ uploads }) => files.map(({ id }) => uploads.get(id)?.problem?.key));
  const { setup, choose } = useBoxSetup(chatId);
  const skills = useSkills(chatId);
  const { facts, readAgain } = useAlongside(chatId, run);
  const [chooser, setChooser] = useKeyedState<'answerer' | 'folder' | 'level' | undefined>(box, undefined);
  const [when, setWhen] = useKeyedState<SendMessage['when']>(box, 'now');
  const [remark, setRemark] = useKeyedState<TranslationKey | undefined>(box, undefined);

  const isWorking = run !== undefined;
  const isEmpty = !text.trim() && !files.length;
  const troubles = files.flatMap(({ name }, index) =>
    problems[index] ? [`${name}: ${t(problems[index] as TranslationKey)}`] : []).join(' ');

  const deliver = (words: string): string | undefined => {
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
  };

  const commands = useCommands({ box, chatId, setup, onSend: deliver, onNewChat, onChanged: readAgain });

  const send = () => {
    const written = store.getState().drafts.get(box);
    if (!written?.text.trim() && !written?.files.length) return;
    setRemark(undefined);
    commands.dismissNote();
    comeBack();
    const found = commands.find(written.text);
    if (found) void commands.run(found.command, found.args, written);
    else deliver(commands.asText(written.text).trim());
  };

  const goTo = (next: string) => {
    if (next === NEW_CHAT) onNewChat?.();
    else onStarted?.(next);
  };
  const edit = (messageId: string) => {
    if (chatId !== undefined) void store.editMessage(chatId, messageId, goTo);
    focus();
  };
  const takeBack = (messageId: string) => {
    if (chatId !== undefined) void store.removeMessage(chatId, messageId, goTo);
    comeBack();
  };

  useImperativeHandle(ref, () => ({ focus: comeBack, send, edit, takeBack }));

  const { addFiles, paste, putIntoText, isDropping, announcement, nameOfPastedText } = useAddedFiles({
    box, boxText, onRemark: setRemark,
  });
  const recorder = useRecorder({ onText: insert, onSound: file => addFiles([file]), onRemark: setRemark });
  const picks = usePicks({ boxText, setup, onRun: command => void commands.run(command, ''), onChooseSetup: choose });
  const search = cursor === undefined ? undefined : searchAt(text, cursor, draft?.mentions);
  const suggestions = useSuggestions({
    search,
    folder: setup?.folder?.path,
    commands,
    skills,
    onCommand: picks.pickCommand,
    onSkill: picks.pickSkill,
    onMention: picks.pickMention,
    onChooseFolder: () => setChooser('folder'),
  });
  const { index, mark, onKey } = useOptionKeys(suggestions.options, suggestions.typed);

  const press = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestions.isOpen) {
      const isEnter = event.key === 'Enter' && !event.shiftKey;
      if (event.key === 'Escape' || (isEnter && !suggestions.options.length)) {
        event.preventDefault();
        suggestions.close();
        if (!isEnter && search) picks.leave(search);
        return;
      }
      if (onKey(event)) return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    if (isTouchDevice() && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) send();
  };

  const place = (name: NonNullable<typeof chooser>) => ({
    open: chooser === name,
    onOpen: () => setChooser(name),
    onClose: () => {
      setChooser(undefined);
      comeBack();
    },
  });
  const chooseFrom = (next: Parameters<typeof choose>[0]) => {
    choose(next);
    setChooser(undefined);
    comeBack();
  };

  return (
    <div className={styles.dock} data-new={chatId === undefined || undefined}>
      <div className={above.above}>
        <Notes
          box={box}
          note={remark ? {
            title: t(remark),
            isBad: remark === 'chat.box.noMicrophone',
            link: remark === 'chat.box.noSpeechAi' ? { text: t('nav.settings'), href: '/settings?section=speech' } : undefined,
          } : commands.note && {
            ...commands.note,
            isBad: commands.note.tone === 'error',
          }}
          onCloseNote={() => {
            setRemark(undefined);
            commands.dismissNote();
            comeBack();
          }}
        />
        {facts && <Alongside facts={facts} onOpen={onOpenDetails} />}
        {chatId !== undefined && <WaitingMessages chatId={chatId} onEdit={edit} onTakeBack={takeBack} onGone={comeBack} />}
      </div>
      <div className={styles.box} data-dropping={isDropping || undefined}>
        {suggestions.isOpen && <Suggestions id={listId} options={suggestions.options} marked={index} onMark={mark} />}
        <Files box={box} files={files} nameOfPastedText={nameOfPastedText} onIntoText={file => void putIntoText(file)} onRemoved={comeBack} />
        <SkillChips
          skills={draft?.skills ?? []}
          onRemove={key => {
            store.changeDraft(box, { skills: draft?.skills?.filter(skill => skill.key !== key) });
            comeBack();
          }}
        />
        <BoxText
          {...boxText.fieldProps}
          aria-label={t('chat.box.message')}
          aria-autocomplete="list"
          aria-controls={suggestions.isOpen ? listId : undefined}
          aria-activedescendant={suggestions.isOpen && index >= 0 ? optionId(listId, index) : undefined}
          placeholder={t(isWorking ? 'chat.box.placeholderWorking' : 'chat.box.placeholder')}
          onKeyDown={press}
          onPaste={paste}
        />
        <div className={styles.tools}>
          <PlusMenu
            onFiles={added => {
              addFiles(added);
              comeBack();
            }}
            onBegin={picks.begin}
            onFolder={() => setChooser('folder')}
            onLevel={() => setChooser('level')}
            onClosed={comeBack}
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
          {isWorking && !isEmpty && recorder.state === 'idle' && <WhenChoice when={when} onChoose={setWhen} onClosed={comeBack} />}
          <Voice recorder={recorder} />
          <SendButton
            stops={isWorking && isEmpty}
            isStopping={isStopping}
            isEmpty={isEmpty}
            onSend={send}
            onStop={() => { if (chatId !== undefined) void store.stopChat(chatId); }}
          />
        </div>
        {isDropping && <div className={styles.dropHere} aria-hidden="true">{t('chat.box.dropHere')}</div>}
      </div>
      <div role="status" style={visuallyHidden}>{troubles || announcement}</div>
    </div>
  );
}
