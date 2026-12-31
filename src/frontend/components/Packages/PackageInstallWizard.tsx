'use client';

import countBy from 'lodash/countBy';
import { Alert, AlertTitle, Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { Fold, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PackagePlace } from '@/frontend/services/packages';
import type { InstallPreview } from '@/shared/types/package/install';
import ChangeNames from './install/ChangeNames';
import ChooseAis from './install/ChooseAis';
import InsideApps from './install/InsideApps';
import InsideAutomations from './install/InsideAutomations';
import InstallResult from './install/InstallResult';
import NeededValues from './install/NeededValues';
import { useInstall } from './install/useInstall';
import { PackageFlowPreview } from './lazily';

export interface PackageInstallWizardProps {
  /** It stays the same while this is open. */
  from: PackagePlace;
  packageName: string;
  version?: string;
  /** The package is installed already, and this brings it to another version. */
  update?: boolean;
  onClose: () => void;
  onInstalled: () => void;
  onShow: (agentId: string) => void;
}

/** One page: what the package needs from the person, what is in it, and one button. Until then nothing is changed here. */
export default function PackageInstallWizard({ from, packageName, version, update, onClose, onInstalled, onShow }: PackageInstallWizardProps) {
  const { t, tp, formatList } = useI18n();
  const install = useInstall({ from, version, onInstalled });
  const { names, result } = install;
  const isUpdate = update ?? install.look.value?.preview?.installedVersion !== undefined;
  const shownName = result?.package?.name ?? install.look.value?.package?.name ?? packageName;

  const page = (inside: InstallPreview, shownVersion: string) => {
    const { info, missingApps = [], leftOut = [], serverDetails: apps = [], flowDetails: agents = [], triggerDetails: automations = [] } = inside;
    const commands = apps.flatMap(({ installCommand, buildCommand }) => [installCommand, buildCommand]).filter((command): command is string => Boolean(command));
    return (
      <Stack spacing={3}>
        <Box>
          {info?.description && <Typography>{info.description}</Typography>}
          <Typography variant="body2" color="textSecondary">
            {[info?.publisher, t('agents.package.version', { version: shownVersion }), ...(info?.tags ?? [])].filter(Boolean).join(' · ')}
          </Typography>
        </Box>
        {commands.length > 0 && (
          <Alert severity="warning">
            <AlertTitle>{t('packages.install.commandWarning')}</AlertTitle>
            {commands.map(command => <Box key={command} component="code" sx={{ display: 'block', overflowWrap: 'anywhere' }}>{command}</Box>)}
          </Alert>
        )}
        {leftOut.length > 0 && (
          <Alert severity="warning">
            {t('packages.install.leftOut')}
            {Object.entries(countBy(leftOut, 'of')).map(([of, count]) => <div key={of}>{tp('packages.install.leftOutSettings', count, { name: of || t('packages.install.leftOutPackage') })}</div>)}
          </Alert>
        )}
        {missingApps.length > 0 && <Alert severity="info">{t('packages.install.missingApps', { names: formatList(missingApps) })}</Alert>}
        <ChooseAis inside={inside} install={install} />
        <NeededValues install={install} />
        <Box>
          {agents.length > 0 && (
            <Fold title={tp('agents.package.flows', agents.length)}>
              {agents.map(agent => <Fold key={agent.localId} title={names.agents.names[agent.localId]}><PackageFlowPreview flow={agent} /></Fold>)}
            </Fold>
          )}
          {apps.length > 0 && <Fold title={tp('agents.package.servers', apps.length)}><InsideApps apps={apps} /></Fold>}
          {automations.length > 0 && <Fold title={tp('agents.package.plannedExecutions', automations.length)}><InsideAutomations automations={automations} nameOf={key => names.automations.names[key]} /></Fold>}
          {agents.length + automations.length > 0 && <Fold title={t('packages.install.renameTitle')}><ChangeNames names={names} /></Fold>}
        </Box>
        {isUpdate && <Typography>{t('packages.install.updateKeeps')}</Typography>}
        {!isUpdate && automations.length > 0 && <Typography>{t('packages.install.triggersDisabledNote')}</Typography>}
        <Failed reason={install.failed}>{t('packages.install.failed')}</Failed>
        {names.errors.length > 0 && <Typography color="error">{t('packages.install.renameInvalid')}</Typography>}
        <MainButton onClick={install.install} loading={install.isBusy} disabled={names.errors.length > 0} sx={{ alignSelf: 'flex-start' }}>
          {t(isUpdate ? 'packages.install.updateAction' : 'packages.install.action')}
        </MainButton>
      </Stack>
    );
  };

  return (
    <Sheet open title={t(isUpdate ? 'packages.install.updateTitle' : 'packages.install.title', { name: shownName })} onClose={onClose}>
      {result
        ? <InstallResult result={result} name={shownName} onShow={onShow} onAgain={install.tryAgain} onClose={onClose} />
        : (
          <Loaded from={install.look} failed={t('packages.browse.previewFailed')}>
            {({ preview, problem, errors, package: found }) => preview ? page(preview, found?.version ?? version ?? '') : <Failed reason={errors.join('\n')}>{t(problem ? `packages.read.${problem}` : 'packages.browse.previewFailed')}</Failed>}
          </Loaded>
        )}
    </Sheet>
  );
}
