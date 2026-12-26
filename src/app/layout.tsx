import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import "./living-watershed.css";
import { hasStartNews } from '@/backend/services/theStart';
import { getHeldBackExposure } from '@/utils/http/exposureMode';
import { createLogger } from '@/utils/logger';
import AppWrapper from "@/frontend/components/AppWrapper";
import { ONLY_OWN_LANGUAGE } from '@/frontend/components/openingWords';
import { themeColors } from '@/frontend/utils/paletteTokens';
import { columnScript } from '@/frontend/components/ui/columnWidth';
import { startScript } from '@/frontend/utils/startScript';
import { connection } from 'next/server';

const log = createLogger('app/layout');

const themeScript = `
(() => {
  let choice = 'system';
  try {
    const saved = window.localStorage.getItem('flujo-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') choice = saved;
  } catch {}
  const dark = choice === 'dark'
    || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.classList.toggle('dark-theme', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
})();
`;

const geistSans = localFont({
  src: "../../public/fonts/geist/Geist.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
  display: "swap",
});

const geistMono = localFont({
  src: "../../public/fonts/geist/GeistMono.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  description: "Design, connect, and run private AI systems from one local operations studio.",
  applicationName: 'FLUJO',
  appleWebApp: { capable: true, title: 'FLUJO', statusBarStyle: 'default' },
  icons: { icon: '/favicon.ico', apple: '/icons/apple-180.png' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: themeColors.light.page },
    { media: '(prefers-color-scheme: dark)', color: themeColors.dark.page },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await connection();
  log.debug('Rendering RootLayout');
  const phoneHost = process.env.FLUJO_AVATAR_PHONE_HOST === '1';
  const isCompiledOnDemand = process.env.NODE_ENV === 'development';
  return (
    <html
      lang="en"
      style={{ colorScheme: 'light' }}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript + columnScript + startScript(!phoneHost && !isCompiledOnDemand) }} />
        <style dangerouslySetInnerHTML={{ __html: ONLY_OWN_LANGUAGE }} />
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <title>FLUJO</title>
        <AppWrapper phoneHost={phoneHost} isHeldBack={getHeldBackExposure() !== undefined} hasStartNews={hasStartNews()}>
          {children}
        </AppWrapper>
      </body>
    </html>
  );
}
