'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, Box, Button, Chip, CircularProgress, Divider, Stack, Typography } from '@mui/material';
import type { PublicRole, RoleImpactPreview } from '@/shared/types/enduringAgent';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import type { TrashEntry } from '@/shared/types/trash';
import { localizeRoleBehavior } from '@/frontend/utils/roleBehaviorLabels';
import RoleActionMenu from './RoleActionMenu';
import RoleVersionHistory from './RoleVersionHistory';
import RoleLoadProblem, { roleLoadProblemKind, type RoleLoadProblemKind } from './RoleLoadProblem';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

export default function RoleDetail({ roleId }: { roleId: string }) {
  const { t } = useI18n();
  const [deleted, setDeleted] = useState<TrashEntry | null>(null);
  const [role, setRole] = useState<PublicRole | null>(null);
  const [impact, setImpact] = useState<RoleImpactPreview | null>(null);
  const [loadProblem, setLoadProblem] = useState<RoleLoadProblemKind | null>(null);

  const load = useCallback(() => Promise.all([rolesService.get(roleId), rolesService.impact(roleId)])
    .then(([nextRole, nextImpact]) => {
      setRole(nextRole);
      setImpact(nextImpact);
      setLoadProblem(null);
    })
    .catch((caught: unknown) => setLoadProblem(roleLoadProblemKind(caught))), [roleId]);

  useEffect(() => { void load(); }, [load]);

  const bringBack = async (entry: TrashEntry) => {
    await trashService.restore(entry.id).then(() => setDeleted(null), () => setLoadProblem('failed'));
    await load();
  };

  if (deleted) {
    return (
      <Stack spacing={2} sx={{ p: { xs: 2, md: 4 }, maxWidth: 900, mx: 'auto', alignItems: 'flex-start' }}>
        <Typography variant="h4" component="h1">{deleted.label}</Typography>
        <Typography role="status">{t('trash.deleted')}</Typography>
        <Stack direction="row" spacing={1}>
          <Button component={Link} href="/roles">{t('roles.back')}</Button>
          <Button onClick={() => void bringBack(deleted)}>{t('trash.restore')}</Button>
        </Stack>
      </Stack>
    );
  }
  if (loadProblem) return <RoleLoadProblem kind={loadProblem} onRetry={() => { setLoadProblem(null); void load(); }} />;
  if (!role || !impact) return <Stack sx={{ alignItems: "center",  p: 6 }}><CircularProgress /></Stack>;

  return (
    <Box sx={{ p: { xs: 2, md: 4 }, maxWidth: 900, mx: 'auto' }}>
      <Button component={Link} href="/roles">{t('roles.back')}</Button>
      <Stack direction="row" sx={{ alignItems: "flex-start", justifyContent: "space-between", gap: 2,  mt: 2 }}>
        <Box>
          <Stack direction="row" sx={{ gap: 1, alignItems: "center" }}>
            <Typography variant="h4" component="h1">{role.name}</Typography>
            {role.archived && <Chip label={t('roles.archived')} />}
          </Stack>
          <Typography sx={{ mt: 2, whiteSpace: 'pre-wrap' }}>{role.prompt}</Typography>
        </Box>
        <Stack direction="row">
          <Button component={Link} href={`/roles/${encodeURIComponent(role.id)}/edit`} startIcon={<ActionIcon.Edit />}>
            {t('roles.edit')}
          </Button>
          <RoleActionMenu
            role={role}
            onChanged={(next) => setRole(next)}
            onDeleted={setDeleted}
          />
        </Stack>
      </Stack>
      <Divider sx={{ my: 3 }} />
      <Typography variant="h6" component="h2">{t('roles.behaviors')}</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5 }}>
        {t('roles.behaviorsHelp')}
      </Typography>
      <Stack sx={{ gap: 1.5,  my: 1.5 }}>
        {role.behaviors.map((behavior) => localizeRoleBehavior(behavior, t)).map((behavior) => (
          <Box
            key={behavior.key}
            sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }}
          >
            <Typography sx={{ fontWeight: 700 }}>{behavior.name}</Typography>
            {behavior.description && (
              <Typography color="text.secondary" sx={{ mt: 0.5 }}>
                {behavior.description}
              </Typography>
            )}
          </Box>
        ))}
      </Stack>
      <Typography variant="h6" component="h2">{t('roles.suggestedApps')}</Typography>
      <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap",  my: 1.5 }}>
        {role.suggestedApps.length === 0
          ? <Typography color="text.secondary">{t('roles.noApps')}</Typography>
          : role.suggestedApps.map((app) => (
            <Chip key={app.mcpServerName} label={app.mcpServerName} color={app.status === 'available' ? 'default' : 'warning'} />
          ))}
      </Stack>
      <Typography variant="h6" component="h2" sx={{ mt: 3 }}>{t('roles.personasUsage')}</Typography>
      <Alert severity="info" sx={{ my: 1.5 }}>
        {impact.personaCount === 0
          ? t('roles.personasNone')
          : t('roles.personasUnchanged', { count: impact.personaCount })}
      </Alert>
      <RoleVersionHistory role={role} onChanged={(next) => { setRole(next); void load(); }} />
    </Box>
  );
}
