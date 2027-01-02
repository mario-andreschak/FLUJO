'use client';

import { useId, useState } from 'react';
import { FormControlLabel, Link as TextLink, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import McpModelRiskAssessmentPanel, { useHasSavedModelRiskAssessment } from '@/frontend/components/mcp/McpModelRiskAssessmentPanel';
import McpSecurityReviewPanel, { useHasSavedSecurityReview } from '@/frontend/components/mcp/McpSecurityReviewPanel';
import ValueRows from '@/frontend/components/shared/values/ValueRows';
import { rowsOf, valuesOf, type ValuePlace, type ValueRow, type Values } from '@/frontend/components/shared/values/valuesInRows';
import { Field, MainButton, QuietButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { missingRequiredValues } from '@/utils/mcp/values';
import Part from '../Part';
import PlainText from '../PlainText';
import AddFailed from './AddFailed';
import type { AppOffer, NewApp, OfferChoice } from './offers';
import TryFirst from './TryFirst';
import { useOfferFacts } from './useOfferFacts';

/** Two independent looks at the code of an app before it runs here. */
export function CodeCheck({ repositoryUrl }: { repositoryUrl?: string }) {
  const { t } = useI18n();
  const hasSecurityReview = useHasSavedSecurityReview(repositoryUrl);
  const hasModelAssessment = useHasSavedModelRiskAssessment(repositoryUrl);
  if (!repositoryUrl) return null;
  return (
    <Part title={t('apps.offer.check')} defaultOpen={hasSecurityReview || hasModelAssessment}>
      <McpSecurityReviewPanel repositoryUrl={repositoryUrl} />
      <McpModelRiskAssessmentPanel repositoryUrl={repositoryUrl} />
    </Part>
  );
}

const placeOf = ({ isHere }: OfferChoice): ValuePlace => isHere ? 'env' : 'headers';
const valuesIn = (config: NewApp, place: ValuePlace): Values => (config as Partial<Record<ValuePlace, Values>>)[place] ?? {};

const whatRuns = (config: NewApp): string => 'command' in config
  ? [config.command, ...config.args ?? []].join(' ')
  : 'serverUrl' in config ? config.serverUrl ?? '' : '';

/** The one choice of an offer: what it asks for, and "Add". */
function Choice({ choice, onAdd }: { choice: OfferChoice; onAdd: (app: NewApp) => Promise<void> }) {
  const { t } = useI18n();
  const { config } = choice;
  const [name, setName] = useState(config.name ?? '');
  const [isAsked, setIsAsked] = useState(false);
  const place = placeOf(choice);
  const asked = missingRequiredValues(config as MCPServerConfig);
  const [rows, setRows] = useState<ValueRow[]>(() => rowsOf(
    Object.fromEntries(asked.map(name => [name, valuesIn(config, place)[name] ?? { value: '', metadata: { isSecret: true } }])), place));
  const adding = useDoing();
  const app = (): NewApp => ({ ...config, name: name.trim(), [place]: { ...valuesIn(config, place), ...valuesOf(rows) } } as NewApp);
  const add = () => {
    setIsAsked(true);
    if (name.trim()) void adding.run(() => onAdd(app()));
  };
  return (
    <Stack component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); add(); }}>
      <div>
        <Typography variant="body2" color="textSecondary">{t(choice.isHere ? 'apps.offer.runs' : 'apps.offer.connects')}</Typography>
        <PlainText>{whatRuns(config)}</PlainText>
      </div>
      {rows.length > 0 && (
        <div>
          <Typography component="h4" sx={{ fontWeight: 570, mb: 1 }}>{t('apps.offer.needs')}</Typography>
          <ValueRows rows={rows} place={place} canAdd={false} missing={asked} onChange={setRows} />
          <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{t('apps.offer.later')}</Typography>
        </div>
      )}
      <Field name="name" label={t('apps.name')} error={isAsked && !name.trim() && t('apps.name.missing')} value={name} onChange={event => setName(event.target.value)} />
      <TryFirst configOf={app} />
      <AddFailed reason={adding.failed} />
      <SheetFooter><MainButton type="submit" loading={adding.isBusy}>{t('common.add')}</MainButton></SheetFooter>
    </Stack>
  );
}

/** One app before it is added: what it is, who made it, what will run and what it asks for. */
export default function OfferPage({ offer, onAdd, onDownload, onOpen }: {
  offer: AppOffer;
  onAdd: (app: NewApp) => Promise<void>;
  onDownload: (repositoryUrl: string) => void;
  /** Opens an app that is here already. */
  onOpen: (name: string) => void;
}) {
  const { t } = useI18n();
  const choiceId = useId();
  const [at, setAt] = useState(0);
  const choice = offer.choices[at];
  const { existingName, repositoryUrl } = offer;
  const facts = useOfferFacts(offer);
  return (
    <Stack spacing={2}>
      <div>
        <Typography component="h3" variant="h3" sx={{ overflowWrap: 'anywhere' }}>{offer.title}</Typography>
        {offer.origin && offer.origin !== offer.title && (
          <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{offer.origin}</Typography>
        )}
        {offer.about && <Typography sx={{ mt: 1, overflowWrap: 'anywhere' }}>{offer.about}</Typography>}
        {facts && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{facts}</Typography>}
        {offer.isUnverified && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{t('apps.offer.unverified')}</Typography>}
      </div>
      {offer.notes.length > 0 && (
        <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 3 }}>
          {offer.notes.map(note => <Typography component="li" variant="body2" key={note}>{note}</Typography>)}
        </Stack>
      )}
      {[...new Set([repositoryUrl, offer.website])].filter(url => url !== undefined).map(url => (
        <TextLink key={url} href={url} target="_blank" rel="noreferrer" sx={{ overflowWrap: 'anywhere' }}>{url}</TextLink>
      ))}
      {existingName ? (
        <SheetFooter><MainButton onClick={() => onOpen(existingName)}>{t('apps.offer.open')}</MainButton></SheetFooter>
      ) : (
        <>
          <CodeCheck repositoryUrl={repositoryUrl} />
          {offer.choices.length > 1 && (
            <div>
              <Typography id={choiceId} component="h4" sx={{ fontWeight: 570 }}>{t('apps.offer.way')}</Typography>
              <RadioGroup aria-labelledby={choiceId} value={at} onChange={event => setAt(Number(event.target.value))}>
                {offer.choices.map(({ label, isHere }, index) => (
                  <FormControlLabel
                    key={label}
                    value={index}
                    control={<Radio />}
                    label={(
                      <>
                        <Typography component="span" sx={{ display: 'block' }}>{t(isHere ? 'apps.view.here' : 'apps.view.elsewhere')}</Typography>
                        <Typography component="span" variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{label}</Typography>
                      </>
                    )}
                  />
                ))}
              </RadioGroup>
            </div>
          )}
          {choice && repositoryUrl && <QuietButton onClick={() => onDownload(repositoryUrl)} sx={{ alignSelf: 'flex-start' }}>{t('apps.offer.downloadInstead')}</QuietButton>}
          {choice && <Choice key={at} choice={choice} onAdd={onAdd} />}
          {!choice && repositoryUrl && (
            <>
              <Typography>{t('apps.offer.onlySource')}</Typography>
              <SheetFooter><MainButton onClick={() => onDownload(repositoryUrl)}>{t('common.add')}</MainButton></SheetFooter>
            </>
          )}
          {!choice && !repositoryUrl && <Typography>{t('apps.offer.noWay')}</Typography>}
        </>
      )}
    </Stack>
  );
}
