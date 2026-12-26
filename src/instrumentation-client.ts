import { tellWhereGoing } from '@/frontend/hooks/useOnTheWay';

export const onRouterTransitionStart = (address: string): void => tellWhereGoing(address);
