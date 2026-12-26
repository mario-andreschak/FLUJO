import type { ReactNode } from 'react';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import BuildOutlined from '@mui/icons-material/BuildOutlined';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import QuestionAnswerOutlined from '@mui/icons-material/QuestionAnswerOutlined';
import type { TranslationKey } from '@/frontend/i18n';
import type { PromptReferenceSuggestion } from '@/utils/shared/promptRefs';

interface Group {
  name: TranslationKey;
  icon?: ReactNode;
  /** Only somebody who builds something special looks for it, so it stays closed until it is asked for. */
  isTechnical?: boolean;
}

const saved: Group = { name: 'agentBuild.refs.saved', icon: <QuestionAnswerOutlined fontSize="small" /> };
const files: Group = { name: 'chat.box.files', icon: <InsertDriveFileOutlined fontSize="small" /> };
const next: Group = { name: 'agentBuild.next', icon: <ArrowForwardRounded fontSize="small" /> };
const technical = (name: TranslationKey): Group => ({ name, isTechnical: true });
const apps = technical('chat.box.apps');

const ofCategory: Record<NonNullable<PromptReferenceSuggestion['category']>, Group> = {
  file: files,
  folder: files,
  builtin: technical('agentBuild.refs.run'),
  node: technical('agentBuild.refs.steps'),
  model: technical('agentBuild.refs.ais'),
  flow: technical('chat.box.agents'),
  mcpserver: apps,
  app: apps,
  conversation: technical('chat.box.chats'),
};
const ofKind: Record<PromptReferenceSuggestion['kind'], Group> = {
  var: saved,
  runres: saved,
  kv: saved,
  tool: { name: 'references.tools', icon: <BuildOutlined fontSize="small" /> },
  resource: files,
  global: { name: 'chat.box.variables', icon: <DataObjectRounded fontSize="small" /> },
  mention: ofCategory.builtin,
};
const inOrder = [saved, ofKind.tool, files, next, ofKind.global, ofCategory.builtin, ofCategory.node, ofCategory.model, ofCategory.flow, apps, ofCategory.conversation];

export const referenceGroup = ({ category, kind, server }: PromptReferenceSuggestion): Group => {
  if (category) return ofCategory[category];
  return server === 'handoff' ? next : ofKind[kind];
};

export const placeOfGroup = (item: PromptReferenceSuggestion): number => inOrder.indexOf(referenceGroup(item));
