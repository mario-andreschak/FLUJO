'use client';

import { useEffect, useEffectEvent, useId, useImperativeHandle, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import omit from 'lodash/omit';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import RemoveModeratorOutlined from '@mui/icons-material/RemoveModeratorOutlined';
import ShieldOutlined from '@mui/icons-material/ShieldOutlined';
import { visuallyHidden } from '@mui/utils';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { MESSAGE_FIELD } from '@/frontend/utils/messageField';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { triedAgent } from '@/frontend/utils/insideOtherPage';
import { isPartOfWord, isSendKey } from '@/frontend/utils/keyboard';
import { levelThatCounts, type ChatSetup, type MatterOptions, type SendMessage } from '@/shared/types/chatPage';
import { MIN_MEETING_PARTICIPANTS } from '@/shared/types/meeting';
import { NEW_CHAT } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { BoxEdge, styleOfHeight, useBoxHeight } from './BoxEdge';
import { BoxText } from './BoxText';
import { Chooser } from './Chooser';
import { Files } from './Files';
import { Notes, type Note } from './Notes';
import { optionId } from '@/frontend/components/ui/OptionList';
import { useOptionKeys } from '@/frontend/components/ui/useOptionKeys';
import { PlusMenu } from './PlusMenu';
import { SendButton, WhenChoice } from './SendButton';
import { SkillChips } from './SkillChips';
import { Suggestions } from './Suggestions';
import { ToWhom } from './ToWhom';
import { useAddedFiles } from './useAddedFiles';
import { useBoxText } from './useBoxText';
import { useCommands } from './useCommands';
import { useEarlierWords } from './useEarlierWords';
import { useFolderOfBox } from './useFolderOfBox';
import { usePicks } from './usePicks';
import { useRecorder } from './useRecorder';
import { useSkills } from './useSkills';
import { useSuggestions } from './useSuggestions';
import { Voice } from './Voice';
import { WaitingMessages } from './WaitingMessages';
import { WhoIsNext } from './WhoIsNext';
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

/** What is chosen under the text. */
export type BoxChoice = 'answerer' | 'folder' | 'level';
type Choice = BoxChoice | 'to';

export interface MessageBoxProps {
  ref?: Ref<MessageBoxHandle>;
  /** Missing while there is no chat yet: the first message makes it. */
  chatId?: string;
  /** Missing while the chat is read. */
  setup: ChatSetup | undefined;
  /** The AI runs on another machine and has nothing that reaches the chosen folder. */
  isFolderOutOfReach?: boolean;
  onChange: (change: Partial<ChatSetup>) => void;
  /** The choices themselves. `onDone` puts the cursor back into the text. */
  renderChoices: (choice: BoxChoice, onDone: () => void) => ReactNode;
  /** What this new chat begins with is not known yet, so its message waits. */
  isLooking?: boolean;
  /** The first message made this chat. */
  onStarted?: (chatId: string) => void;
  /** A command asks for another chat, or without one for a new one. */
  onOpenChat?: (chatId?: string) => void;
  /** The message that would have made this chat left it, or came back: its words are in the box of this chat now. */
  onMoved?: (chatId: string | undefined) => void;
  /** Lets several answer in this new chat. */
  onMeeting?: () => void;
  /** Nobody can answer, and somebody sends a message or wants to choose who answers. */
  onNoAnswerer?: (asks: 'before sending' | 'before writing') => void;
  /** What goes on beside the talk. */
  alongside?: ReactNode;
  /** What the person wrote in this chat, the last first. */
  earlierWords?: () => readonly string[];
}

/**
 * Where the person writes. It is never locked: not while the agent works, not while the chat loads, not offline.
 * Somebody who may only look has no box; what they typed before stays readable.
 */
export function MessageBox({
  ref, chatId, setup, isFolderOutOfReach = false, onChange, renderChoices, isLooking = false, onStarted, onOpenChat, onMoved, onMeeting,
  onNoAnswerer, alongside, earlierWords = () => [],
}: MessageBoxProps) {
  const { t, formatNumber } = useI18n();
  const isLookOnly = useIsLookOnly();
  const store = useChatActions();
  const listId = useId();
  const box = chatId ?? NEW_CHAT;
  const dock = useRef<HTMLDivElement>(null);
  const [height] = useBoxHeight();
  const { run, isStopping } = useChatStore(({ chats }) => {
    const chat = chatId === undefined ? undefined : chats.get(chatId);
    return { run: chat?.run?.id, isStopping: chat?.stopping ?? false };
  });
  const boxText = useBoxText(box);
  const { text, draft, cursor, focus, comeBack, insert } = boxText;
  const files = draft?.files ?? [];
  const problems = useChatStore(({ uploads }) => files.map(({ id }) => uploads.get(id)?.problem?.key));
  const skills = useSkills(chatId);
  const [chooser, setChooser] = useKeyedState<Choice | undefined>(box, undefined);
  const [when, setWhen] = useKeyedState<SendMessage['when']>(box, 'now');
  const [toWhom, setToWhom] = useKeyedState<string | undefined>(box, undefined);
  const [remark, setRemark] = useKeyedState<TranslationKey | undefined>(box, undefined);

  const isWorking = run !== undefined;
  const asksAboutWork = useChatStore(({ matters }) => [...matters.values()].some(({ kind, chat, helper, options }) =>
    kind === 'task' && chat === chatId && !helper && (options as MatterOptions['task']).goesBack === true));
  const isMeeting = setup?.answerer.kind === 'meeting';
  const members = isMeeting ? setup.meeting?.participants ?? [] : [];
  const hearer = members.find(({ id }) => id === toWhom);
  const isEmpty = !text.trim() && !files.length;
  const troubles = files.flatMap(({ name }, index) =>
    problems[index] ? [`${name}: ${t(problems[index] as TranslationKey)}`] : []).join(' ');

  const canAnswer = chatId === undefined
    ? !isLooking && Boolean(setup?.answerer.id) && !(isMeeting && members.length < MIN_MEETING_PARTICIPANTS)
    : setup === undefined || Boolean(setup.answerer.id) || !onNoAnswerer;
  /** Returns the chat that has the message now. */
  const pass = (words: string, setupNow = setup): string => {
    const { drafts, chats } = store.getState();
    const { mentions, files: written, skills: chosen } = drafts.get(box) ?? {};
    const message = { text: words, mentions, files: written?.length ? written : undefined, skills: chosen };
    if (chatId === undefined) {
      return store.startChat({
        ...message, setup: isMeeting ? setupNow! : omit(setupNow!, 'meeting'), ...(triedAgent() === undefined ? {} : { isTrial: true }),
      });
    }
    store.send(chatId, {
      ...message,
      when: chats.get(chatId)?.run ? when : 'now',
      ...(hearer ? { to: { id: hearer.id, name: hearer.name } } : {}),
    });
    return chatId;
  };
  const deliver = (words: string): string | undefined => {
    if (!canAnswer) {
      onNoAnswerer?.('before sending');
      return undefined;
    }
    const chat = pass(words);
    if (chatId === undefined) onStarted?.(chat);
    setWhen('now');
    setToWhom(undefined);
    return chat;
  };

  const commands = useCommands({ box, chatId, setup, onSend: deliver, onOpenChat });
  const { work: folderWork, due, sendAs, wait } = useFolderOfBox(box);

  const send = (): string | undefined => {
    const written = store.getState().drafts.get(box);
    if (!written?.text.trim() && !written?.files.length) return undefined;
    setRemark(undefined);
    commands.dismissNote();
    comeBack();
    const found = commands.find(written.text);
    const words = commands.asText(written.text).trim();
    const passFromAway = found ? undefined : (folder: ChatSetup['folder']) => pass(words, setup && { ...setup, folder });
    if (canAnswer && (!found || commands.givesWork(found)) && wait(written.text, passFromAway)) return undefined;
    if (!found) return deliver(words);
    void commands.run(found.command, found.args, written);
    return undefined;
  };
  const sendDue = useEffectEvent((words: string) => sendAs(words, send));
  useEffect(() => { if (due) sendDue(due.words); }, [due]);

  const folderTrouble = remark || commands.note || folderWork?.isBusy !== false || chooser === 'folder' ? undefined : folderWork;

  const goTo = (next: string) => onMoved?.(next === NEW_CHAT ? undefined : next);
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
  const recorder = useRecorder({
    onText: insert,
    onSound: file => addFiles([file]),
    onSoundWritten: file => {
      const added = files.find(({ name, size }) => name === file.name && size === file.size);
      if (added) store.removeDraftFile(box, added.id);
      setRemark('chat.box.writtenDown');
    },
    onRemark: setRemark,
  });
  const actOnRemark: Partial<Record<TranslationKey, NonNullable<Note['act']>>> = {
    'chat.box.notWritten': { text: t('chat.talk.tryAgain'), onPress: recorder.tryAgain },
    'chat.box.writtenDown': { text: t('chat.box.sendSound'), onPress: recorder.addSound },
  };
  const picks = usePicks({ boxText, setup, onRun: command => void commands.run(command, ''), onChooseSetup: onChange });
  const search = cursor === undefined ? undefined : searchAt(text, cursor, draft?.mentions);
  const suggestions = useSuggestions({
    search,
    chatId,
    folder: setup?.folder?.path,
    agent: setup?.answerer.kind === 'agent' ? setup.answerer.id : undefined,
    commands,
    skills,
    onCommand: picks.pickCommand,
    onSkill: picks.pickSkill,
    onMention: picks.pickMention,
    onChooseFolder: () => setChooser('folder'),
  });
  const bringBack = useEarlierWords(boxText, earlierWords);
  const { index, mark, onKey } = useOptionKeys(suggestions.options, suggestions.typed);

  const press = (event: KeyboardEvent) => {
    if (isPartOfWord(event)) return;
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
    if (bringBack(event) || !isSendKey(event)) return;
    event.preventDefault();
    if (!event.repeat) send();
  };

  const placeholder = () => {
    if (asksAboutWork) return t('chat.box.placeholderAsked');
    if (!isMeeting) return t(isWorking ? 'chat.box.placeholderWorking' : 'chat.box.placeholder');
    if (chatId === undefined) return t('chat.meeting.aboutExample');
    return hearer ? t('chat.meeting.sayToOne', { name: hearer.name }) : t('chat.meeting.sayToAll');
  };
  const isMissing = setup !== undefined && !isLooking && !setup.answerer.id;
  const closeChooser = () => {
    setChooser(undefined);
    comeBack();
  };
  const choices = (name: Choice) => name !== 'to' ? renderChoices(name, closeChooser) : (
    <ToWhom
      members={members}
      chosen={hearer?.id}
      onChoose={id => {
        setToWhom(id);
        closeChooser();
      }}
    />
  );
  const choice = (name: Choice) => ({
    open: chooser === name,
    onOpen: () => {
      if (name === 'answerer' && isMissing && onNoAnswerer) onNoAnswerer('before writing');
      else setChooser(name);
    },
    onClose: closeChooser,
    children: chooser === name && choices(name),
  });

  return (
    <div ref={dock} className={styles.dock} data-new={chatId === undefined || undefined} style={chatId === undefined ? undefined : styleOfHeight(height)}>
      <div className={above.above}>
        <Notes
          box={box}
          note={remark ? {
            title: t(remark),
            act: recorder.state === 'idle' ? actOnRemark[remark] : undefined,
            isBad: remark === 'chat.box.noMicrophone' || remark === 'chat.box.microphoneNeedsSecure',
            link: remark === 'chat.box.noSpeechAi' || remark === 'chat.box.notWritten' ? { text: t('nav.settings'), href: '/settings?section=speech' }
              : remark === 'chat.box.microphoneNeedsSecure' ? { text: t('phone.menu'), href: '/phone' } : undefined,
          } : commands.note ? {
            ...commands.note,
            isBad: commands.note.tone === 'error',
          } : folderTrouble && {
            title: t('chat.setup.folderAndBranch'),
            says: t(folderTrouble.failed),
            reason: folderTrouble.reason,
            isBad: true,
          }}
          onCloseNote={() => {
            setRemark(undefined);
            commands.dismissNote();
            if (folderTrouble) store.folderWork.dismiss(box);
            comeBack();
          }}
        />
        {!isEmpty && folderWork?.isBusy && folderWork.isAwaited && <p role="status" className={above.quiet}>{t('chat.start.sendsSoon')}</p>}
        {alongside}
        {chatId !== undefined && <WhoIsNext chatId={chatId} />}
        {chatId !== undefined && <WaitingMessages chatId={chatId} onEdit={edit} onTakeBack={takeBack} onGone={comeBack} />}
      </div>
      {isLookOnly ? text.trim() && <div className={styles.box}><BoxText {...boxText.fieldProps} id={MESSAGE_FIELD} aria-label={t('chat.box.message')} readOnly /></div> : (
        <div className={styles.box} data-tour="chat-input" data-dropping={isDropping || undefined}>
          {chatId !== undefined && <BoxEdge dock={dock} field={boxText.fieldProps.ref} />}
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
            id={MESSAGE_FIELD}
            aria-label={t('chat.box.message')}
            aria-autocomplete="list"
            aria-controls={suggestions.isOpen ? listId : undefined}
            aria-activedescendant={suggestions.isOpen && index >= 0 ? optionId(listId, index) : undefined}
            placeholder={placeholder()}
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
              isMeeting={isMeeting}
              onClosed={comeBack}
            />
            {setup && (
              <>
                {isMeeting && chatId !== undefined ? (
                  <Chooser
                    {...choice('to')}
                    className={styles.who}
                    label={t('chat.meeting.toWhom')}
                    value={hearer?.name ?? t('chat.meeting.toEverybody')}
                    icon={<ForumOutlined />}
                  />
                ) : (
                  <Chooser
                    {...choice('answerer')}
                    className={isLooking ? `${styles.who} ${styles.looks}` : styles.who}
                    label={t('chat.box.whoAnswers')}
                    tour="chat-answerer"
                    value={isMeeting
                      ? `${t('chat.meeting.title')} (${formatNumber(members.length)})`
                      : setup.answerer.name || t(isLooking ? 'chat.start.looking' : 'chat.setup.chooseAi')}
                    icon={isMeeting && <ForumOutlined />}
                    isMissing={isMissing}
                  />
                )}
                {!isLooking && (
                  <Chooser
                    {...choice('folder')}
                    className={styles.isSign}
                    label={t('chat.box.folder')}
                    value={folderWork?.isBusy ? t('chat.setup.folderComes') : setup.folder
                      ? isFolderOutOfReach ? t('chat.box.folderNotReached', { folder: setup.folder.name }) : setup.folder.name
                      : t('chat.box.noFolder')}
                    icon={<FolderOpenRounded />}
                  />
                )}
                {!isLooking && (
                  <Chooser
                    {...choice('level')}
                    className={styles.isSign}
                    label={t('chat.box.level')}
                    value={t(`chat.box.level.${levelThatCounts(setup)}`)}
                    icon={levelThatCounts(setup) === 'never' ? <RemoveModeratorOutlined className={styles.unasked} /> : <ShieldOutlined />}
                  />
                )}
              </>
            )}
            <span className={styles.space} />
            {isWorking && !isMeeting && !isEmpty && recorder.state === 'idle' && <WhenChoice when={when} onChoose={setWhen} onClosed={comeBack} />}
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
      )}
      <div role="status" style={visuallyHidden}>{troubles || announcement}</div>
    </div>
  );
}
