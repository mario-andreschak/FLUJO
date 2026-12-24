import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import Settings from '@/frontend/components/Settings';

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ section?: string | string[] }> }) {
  if ((await searchParams).section === 'onboarding') redirect('/docs#tour');
  return <Suspense><Settings /></Suspense>;
}
