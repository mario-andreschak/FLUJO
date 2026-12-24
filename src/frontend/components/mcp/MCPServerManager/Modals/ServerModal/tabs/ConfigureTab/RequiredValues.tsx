import { Alert, Stack, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isSecretEnvVar } from '@/utils/shared/common';
import type { EnvVarValue, MCPServerConfig } from '@/shared/types/mcp';
import { mergeMcpValues, plainMcpValues } from '@/utils/mcp/values';

const isSecret = (name: string, value: EnvVarValue | undefined) => typeof value === 'object'
  ? value.metadata.isSecret : /authorization/i.test(name) || isSecretEnvVar(name);

/** The keys and settings an app cannot start without, asked for before anything else in the form. */
export default function RequiredValues({ names, config, onChange }: {
  names: string[];
  config: MCPServerConfig;
  onChange: (changes: { env?: Record<string, EnvVarValue>; headers?: Record<string, EnvVarValue> }) => void;
}) {
  const { t } = useI18n();
  const given = config as { headers?: Record<string, EnvVarValue>; env?: Record<string, EnvVarValue> };
  const isRemote = config.transport === 'sse' || config.transport === 'streamable';
  return (
    <Alert severity="warning" slotProps={{ message: { sx: { flex: 1, overflow: 'visible' } } }}>
      <Stack spacing={2}>
        <Typography variant="body2">{t('mcp.configure.enterRequired')}</Typography>
        {names.map((name) => {
          const place = isRemote && !(name in (given.env ?? {})) ? 'headers' : 'env';
          const values = given[place];
          return <TextField
            key={name}
            fullWidth
            size="small"
            label={name}
            type={isSecret(name, values?.[name]) ? 'password' : 'text'}
            autoComplete="off"
            value={plainMcpValues(values)[name] ?? ''}
            onChange={(event) => onChange({ [place]: mergeMcpValues(
              { ...values, [name]: values?.[name] ?? (isSecret(name, undefined) ? { value: '', metadata: { isSecret: true } } : '') },
              { [name]: event.target.value },
            ) })}
          />;
        })}
      </Stack>
    </Alert>
  );
}
