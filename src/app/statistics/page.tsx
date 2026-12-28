import UsagePage from '@/frontend/components/usage/UsagePage';
import { ForOneself } from '@/frontend/access/LookOnly';

export default function Usage() {
  return <ForOneself><UsagePage /></ForOneself>;
}
