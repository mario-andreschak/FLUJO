'use client';

import { Alert, Box, Link as TextLink, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { McpbPlatform, McpbReview, McpbSignature } from '@/shared/types/mcp/mcpb';
import Part from '../Part';
import PlainText from '../PlainText';

const NOTE = { signed: 'success', invalid: 'error', unsigned: 'info' } as const;

/** Who signed the bundle, and whether that can be trusted. */
function Signature({ signature }: { signature: McpbSignature }) {
  const { t, formatDate } = useI18n();
  const { status, signer, problem = 'damaged' } = signature;
  const day = (date?: string) => date ? formatDate(date, { dateStyle: 'medium' }) : '';
  const name = signer ? signer.organization ? `${signer.name} (${signer.organization})` : signer.name : '';
  const note = status === 'signed'
    ? t('mcp.bundle.signatureNote.signed', { signer: name, issuer: signer?.issuer ?? '', date: day(signer?.validTo) })
    : status === 'invalid'
      ? t('mcp.bundle.signatureNote.invalid', {
        reason: t(`mcp.bundle.signatureProblem.${problem}`, { date: day(problem === 'not-yet-valid' ? signer?.validFrom : signer?.validTo) }),
      })
      : name ? t('mcp.bundle.signatureNote.untrusted', { signer: name }) : t('mcp.bundle.signatureNote.unsigned');
  return (
    <Alert severity={NOTE[status]} role="note" data-testid="mcpb-signature">
      <Typography variant="body2" sx={{ fontWeight: 600 }}>{t(`mcp.bundle.signature.${status}`)}</Typography>
      <Typography variant="body2">{note}</Typography>
    </Alert>
  );
}

function Things({ title, things }: { title: string; things: McpbReview['tools'] }) {
  if (!things.length) return null;
  return (
    <div>
      <Typography component="h4" sx={{ fontWeight: 570 }}>{title}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 3 }}>
        {things.map(({ name, description }) => (
          <Typography key={name} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>{description ? `${name}: ${description}` : name}</Typography>
        ))}
      </Box>
    </div>
  );
}

const PLATFORMS: readonly string[] = ['darwin', 'win32', 'linux'] satisfies McpbPlatform[];

/** What a bundle is, who made it and what will run, before it is added. */
export default function BundleReview({ review }: { review: McpbReview }) {
  const { t, formatList, formatNumber } = useI18n();
  const { author, launch, runtimes, serverType, existing } = review;
  const platform = (name: string) => PLATFORMS.includes(name) ? t(`mcp.bundle.platform.${name as McpbPlatform}`) : name;
  const megabytes = (bytes: number) => formatNumber(bytes / 1024 ** 2, { style: 'unit', unit: 'megabyte', maximumSignificantDigits: 2 });
  const links = [
    ['mcp.bundle.link.homepage', review.homepage],
    ['mcp.bundle.link.repository', review.repositoryUrl],
    ['mcp.bundle.link.documentation', review.documentation],
    ['mcp.bundle.link.support', review.support],
  ] as const;
  const runtime = serverType === 'node' && runtimes.node
    ? t('mcp.bundle.needsNode', { range: runtimes.node, version: review.flujoNodeVersion })
    : (serverType === 'python' || serverType === 'uv') && runtimes.python ? t('mcp.bundle.needsPython', { range: runtimes.python }) : '';

  return (
    <Stack spacing={2}>
      <div>
        <Typography component="h3" variant="h3" sx={{ overflowWrap: 'anywhere' }}>{review.displayName}</Typography>
        <Typography variant="body2" color="textSecondary">
          {[t('mcp.bundle.version', { version: review.version }), t('mcp.bundle.byAuthor', { author: author.name })].join(' · ')}
        </Typography>
        <Typography sx={{ mt: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.description}</Typography>
      </div>
      {!review.platformSupported && (
        <Alert severity="error">
          {t('mcp.bundle.wrongPlatform', { platform: platform(review.thisPlatform), platforms: formatList(review.platforms.map(platform)) })}
        </Alert>
      )}
      {existing?.hasFiles && <Alert severity="info">{t('mcp.bundle.upgradeInfo', { name: existing.serverName, from: existing.version, to: review.version })}</Alert>}
      <Signature signature={review.signature} />
      {review.warnings.map(warning => (
        <Alert key={warning} severity="warning">
          {t(`mcp.bundle.warning.${warning}`, { version: review.manifestVersion, signer: existing?.signer ?? '' })}
        </Alert>
      ))}
      <Part title={t('apps.bundle.details')}>
        <Typography variant="body2">{t('mcp.bundle.trustNote', { author: author.name })}</Typography>
        <div>
          <Typography variant="body2">{t(`mcp.bundle.type.${serverType}`)}</Typography>
          <PlainText label={t('mcp.bundle.section.runs')}>{[launch.command, ...launch.args].join(' ')}</PlainText>
          {launch.envNames.length > 0 && <Typography variant="body2" color="textSecondary">{t('mcp.bundle.envNames', { names: formatList(launch.envNames) })}</Typography>}
          {runtime && <Typography variant="body2" color="textSecondary">{runtime}</Typography>}
        </div>
        <Typography variant="body2">
          {review.platforms.length ? formatList(review.platforms.map(platform)) : t('mcp.bundle.platform.all')}{' · '}
          {t('mcp.bundle.files', {
            count: formatNumber(review.files.count), packed: megabytes(review.files.packedBytes), unpacked: megabytes(review.files.unpackedBytes),
          })}
        </Typography>
        <Things title={t('mcp.bundle.section.tools')} things={review.tools} />
        {review.tools.length > 0 && review.toolsGenerated && <Typography variant="body2" color="textSecondary">{t('mcp.bundle.toolsMore')}</Typography>}
        {review.tools.length === 0 && <Typography variant="body2" color="textSecondary">{t('mcp.bundle.noTools')}</Typography>}
        <Things title={t('mcp.bundle.section.prompts')} things={review.prompts} />
        {review.license && <Typography variant="body2">{t('mcp.bundle.license', { license: review.license })}</Typography>}
        {links.map(([label, href]) => href && (
          <TextLink key={label} href={href} target="_blank" rel="noopener noreferrer">{t(label)}</TextLink>
        ))}
        {review.privacyPolicies.length > 0 && (
          <div>
            <Typography component="h4" sx={{ fontWeight: 570 }}>{t('mcp.bundle.privacy')}</Typography>
            {review.privacyPolicies.map(url => (
              <TextLink key={url} href={url} target="_blank" rel="noopener noreferrer" sx={{ display: 'block', overflowWrap: 'anywhere' }}>{url}</TextLink>
            ))}
          </div>
        )}
      </Part>
    </Stack>
  );
}
