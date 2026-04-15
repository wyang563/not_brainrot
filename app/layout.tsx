import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import './globals.css';
import { Providers } from './providers';
import { NavBar } from '@/components/nav-bar';

export const metadata: Metadata = {
  title: 'not-brainrot',
  description: 'Personal RSS feed compiler',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'not-brainrot',
  },
  icons: {
    apple: '/icons/icon-192.png',
  },
};

export const viewport: Viewport = {
  themeColor: '#0a0a0a',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-background text-foreground min-h-screen">
        <Providers>
          <Suspense fallback={<div className="h-24 border-b border-border" />}>
            <NavBar />
          </Suspense>
          <main className="mx-auto max-w-2xl px-3 pb-10">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
