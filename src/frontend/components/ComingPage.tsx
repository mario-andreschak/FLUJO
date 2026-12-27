import { Box } from '@mui/material';
import { ComingChat } from '@/frontend/chat/ComingChat';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatOfAddress, isChatPage } from '@/frontend/utils/chatAddresses';
import Spinner from './shared/Spinner';
import { HeadSearch, PageLayout } from './ui';
import { WIDE_PAGE } from './ui/pageMargins';
import { headAt } from './ui/places';

const nothing = () => undefined;

/** The head of a page that is still on its way, where it will stand. */
export default function ComingPage({ address }: { address: Pick<URL, 'pathname' | 'searchParams'> }) {
  const { t } = useI18n();
  if (isChatPage(address.pathname)) return <ComingChat chatId={chatOfAddress(address)} />;
  const head = headAt(address.pathname);
  if (!head) return <Box sx={WIDE_PAGE}><Spinner /></Box>;
  const { up, title, lead, search, width } = head;
  return (
    <PageLayout
      title={t(title)}
      description={lead && t(lead)}
      width={width}
      back={up && { label: t(up.title), href: up.path }}
      action={search && <Box inert><HeadSearch label={t(search)} typed="" onTyped={nothing} says={undefined} /></Box>}
    >
      <Spinner />
    </PageLayout>
  );
}
