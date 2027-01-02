'use client';

import { Autocomplete, FormControlLabel, MenuItem, Stack, Switch, Typography } from '@mui/material';
import SchemaParamsForm from '@/frontend/components/shared/SchemaParamsForm';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Fold } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { mcpService } from '@/frontend/services/mcp';
import {
  mcpEventDelivery,
  mcpEventDeliveryModes,
  mcpEventSource,
  preferredMcpEventDelivery,
  type McpEventDeliveryMode,
  type McpEventTriggerConfig,
} from '@/shared/types/plannedExecution';
import AppField from './AppField';

const FRESH = { eventName: '', arguments: {}, delivery: undefined };

/** The chat's id, also from the whole address of the chat. */
export function chatIdOf(text: string): string {
  const typed = text.trim();
  if (!typed.includes('conversation=') || !URL.canParse(typed, 'http://localhost')) return typed;
  return new URL(typed, 'http://localhost').searchParams.get('conversation')?.trim() ?? typed;
}

async function eventsOf(app: string) {
  const { error, ...offered } = await mcpService.listServerEvents(app);
  if (error) throw new Error(error);
  return offered;
}

interface AppEventStartProps {
  config: McpEventTriggerConfig;
  onChange: (config: McpEventTriggerConfig) => void;
}

/** Which app, and what it has to report. How the reports come here is folded away. */
export default function AppEventStart({ config, onChange }: AppEventStartProps) {
  const { t } = useI18n();
  const { serverName } = config;
  const offer = useReading(serverName ? `events of ${serverName}` : null, () => eventsOf(serverName), ['servers']);
  const offered = offer.value;
  const isMessages = mcpEventSource(config) === 'claude-channel';

  const event = offered?.events.find(({ name }) => name === config.eventName);
  const isLookOnly = useIsLookOnly();
  useHasControl(!isMessages && event?.inputSchema ? 'trigger.arguments' : undefined);
  const ways = event ? mcpEventDeliveryModes(event.delivery) : [];
  const way = mcpEventDelivery(config);
  const isUnable = offered && (isMessages ? !offered.channel : !offered.supported);

  return (
    <Stack useFlexGap spacing={1.5}>
      <AppField app={serverName} offer={offer} onPick={app => onChange({ ...config, ...FRESH, serverName: app })} />
      {isUnable && <Typography role="status" color="error">{t(isMessages ? 'automations.start.noMessages' : 'automations.start.noEvents')}</Typography>}
      {!isMessages && (
        <Autocomplete
          disabled={!serverName || isLookOnly}
          loading={!offered && !offer.failure}
          loadingText={t('common.loading')}
          noOptionsText={t(offer.failure ? 'automations.plan.notRead' : 'ui.list.nothingFound')}
          options={offered?.events.map(({ name }) => name) ?? []}
          value={config.eventName || null}
          onChange={(_event, picked) => onChange({
            ...config,
            ...FRESH,
            eventName: picked ?? '',
            delivery: preferredMcpEventDelivery(offered?.events.find(({ name }) => name === picked)?.delivery),
          })}
          renderInput={params => <Field {...params} label={t('automations.start.event')} help={event?.description} />}
        />
      )}
      {!isMessages && event?.inputSchema && (
        <SchemaParamsForm schema={event.inputSchema} values={config.arguments ?? {}} onChange={args => onChange({ ...config, arguments: args })} />
      )}
      <Fold title={t('automations.start.eventFold')} defaultOpen={isMessages || Boolean(config.steerConversationId)}>
        <Stack useFlexGap spacing={1.5}>
          {!isMessages && ways.length > 0 && (
            <Field
              select
              label={t('automations.start.way')}
              help={t('automations.start.wayHelp')}
              value={ways.includes(way) ? way : ''}
              onChange={({ target }) => onChange({ ...config, delivery: target.value as McpEventDeliveryMode })}
            >
              {ways.map(item => <MenuItem key={item} value={item}>{t(`automations.start.way.${item}`)}</MenuItem>)}
            </Field>
          )}
          <div>
            <FormControlLabel
              control={<Switch checked={isMessages} onChange={({ target }) => onChange({ ...config, ...FRESH, source: target.checked ? 'claude-channel' : undefined })} />}
              label={t('automations.start.messages')}
            />
            <Typography variant="body2" color="textSecondary">{t('automations.start.messagesHelp')}</Typography>
          </div>
          <Field
            label={t('automations.start.intoChat')}
            help={t('automations.start.intoChatHelp')}
            value={config.steerConversationId ?? ''}
            onChange={({ target }) => onChange({ ...config, steerConversationId: chatIdOf(target.value) || undefined })}
          />
        </Stack>
      </Fold>
    </Stack>
  );
}
