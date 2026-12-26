import type { MetadataRoute } from 'next';

/** What a phone puts on its home screen. Everybody can read it, so it says nothing about this FLUJO or its people. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'FLUJO',
    short_name: 'FLUJO',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#12131a',
    theme_color: '#12131a',
    icons: [
      { src: '/icons/app-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/app-512-cut.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
