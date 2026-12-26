import { Box } from '@mui/material';
import { ComingChat } from '@/frontend/chat/ComingChat';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatOfAddress, isChatPage } from '@/frontend/utils/chatAddresses';
import Spinner from './shared/Spinner';
import { HeadSearch, PageHead, WayUp } from './ui';
import { WIDE_PAGE } from './ui/pageMargins';
import { headAt } from './ui/places';

const nothing = () => undefined;

/** The head of a page that is still on its way, where it will stand. */
export default function ComingPage({ address }: { address: Pick<URL, 'pathname' | 'searchParams'> }) {
  const { t } = useI18n();
  if (isChatPage(address.pathname)) return <ComingChat chatId={chatOfAddress(address)} />;
  const head = headAt(address.pathname);
  if (!head) return <Box sx={WIDE_PAGE}><Spinner /></Box>;
  const { up, title, lead, search, margins = WIDE_PAGE, width } = head;
  return (
    <Box sx={margins}>
      <Box sx={{ maxWidth: width, mx: 'auto' }}>
        {up && <WayUp href={up.path}>{t(up.title)}</WayUp>}
        <PageHead
          title={t(title)}
          description={lead && t(lead)}
          action={search && <Box inert><HeadSearch label={t(search)} typed="" onTyped={nothing} says={undefined} /></Box>}
        />
        <Box sx={{ mt: 3 }}><Spinner /></Box>
      </Box>
    </Box>
  );
}
