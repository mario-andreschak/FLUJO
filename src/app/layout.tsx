import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import "./globals.css";
import "./living-watershed.css";
import { createLogger } from '@/utils/logger';
import AppWrapper from "@/frontend/components/AppWrapper";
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
  root.classList.add('modern-theme');
  root.classList.remove('legacy-theme');
  root.dataset.visualStyle = 'modern';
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
});

export const metadata: Metadata = {
  title: {
    default: "FLUJO: Local AI Operations",
    template: "%s · FLUJO",
  },
  description: "Design, connect, and run private AI systems from one local operations studio.",
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#12131a' },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await connection();
  log.debug('Rendering RootLayout');
  return (
    <html
      lang="en"
      className="modern-theme"
      data-visual-style="modern"
      style={{ colorScheme: 'light' }}
      suppressHydrationWarning
    >
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <Script id="flujo-theme" strategy="beforeInteractive">
          {themeScript}
        </Script>
        <AppWrapper phoneHost={process.env.FLUJO_AVATAR_PHONE_HOST === '1'}>
          {children}
        </AppWrapper>
      </body>
    </html>
  );
}
