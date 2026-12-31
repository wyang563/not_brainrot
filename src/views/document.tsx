import { raw } from 'hono/html';
import type { Child } from 'hono/jsx';
import { assets } from '../assets';

export function PageDocument({
  title = 'not-brainrot',
  includeAppScript = false,
  bodyClass = '',
  children,
}: {
  title?: string;
  includeAppScript?: boolean;
  bodyClass?: string;
  children: Child;
}) {
  const { css, js, build } = assets();
  const baseClass = 'bg-background text-foreground min-h-screen font-sans antialiased';
  return (
    <>
      {raw('<!doctype html>')}
      <html lang="en" data-build={build}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="theme-color" content="#111214" />
          <title>{title}</title>
          <meta name="description" content="Personal RSS feed compiler" />
          <link rel="manifest" href="/manifest.json" />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
          <meta name="apple-mobile-web-app-title" content="not-brainrot" />
          <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
          <link rel="icon" href="/favicon.ico" sizes="any" />
          <link rel="preload" href="/fonts/dm-sans.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
          <link rel="preload" href="/fonts/jersey-10.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
          <link rel="preload" href="/fonts/vt323.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
          <style>{raw(css)}</style>
          {includeAppScript && (
            <script>
              {raw(
                `try{if(localStorage.getItem('nr-magnetic')!=='off'){var d=document.documentElement.classList;d.add('feed-magnetic');if(location.pathname==='/')d.add('feed-magnetic-on')}}catch(e){}`,
              )}
            </script>
          )}
          {includeAppScript && <script src={js} defer></script>}
        </head>
        <body class={bodyClass ? `${baseClass} ${bodyClass}` : baseClass}>{children}</body>
      </html>
    </>
  );
}
