import { raw } from 'hono/html';
import { assets } from '../assets';
import { SESSION_DURATION_DAYS } from '../lib/auth';
import { inputClass } from './components';

export function LoginPage({ error, next }: { error?: string; next?: string }) {
  const { css, build } = assets();
  return (
    <>
      {raw('<!doctype html>')}
      <html lang="en" data-build={build}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="theme-color" content="#0a0a0a" />
          <title>Sign in · not-brainrot</title>
          <meta name="description" content="Personal RSS feed compiler" />
          <link rel="manifest" href="/manifest.json" />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
          <meta name="apple-mobile-web-app-title" content="not-brainrot" />
          <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
          <link rel="icon" href="/favicon.ico" sizes="any" />
          <link rel="preload" href="/fonts/rambla-400.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
          <link rel="preload" href="/fonts/rambla-700.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
          <style>{raw(css)}</style>
        </head>
        <body class="bg-background text-foreground min-h-screen font-rambla antialiased flex items-center justify-center px-4">
          <main class="w-full max-w-sm">
            <form
              method="post"
              action="/login"
              data-testid="login-form"
              class="rounded-lg border border-border bg-card p-6 flex flex-col gap-4"
            >
              <div class="flex flex-col gap-1">
                <h1 class="font-bold text-2xl tracking-tight">Not Brain Rot</h1>
                <p class="text-xs text-muted-foreground">Enter the password to continue.</p>
              </div>
              {next && next !== '/' && <input type="hidden" name="next" value={next} />}
              <input
                type="password"
                name="password"
                required
                autofocus
                autocomplete="current-password"
                placeholder="Password"
                aria-label="Password"
                data-testid="login-password"
                class={inputClass}
              />
              {error && (
                <p data-testid="login-error" role="alert" class="text-xs text-destructive">
                  {error}
                </p>
              )}
              <button
                type="submit"
                data-testid="login-submit"
                class="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm font-bold"
              >
                Unlock
              </button>
              <p class="text-xs text-muted-foreground text-center">
                This device will stay signed in for {SESSION_DURATION_DAYS} days.
              </p>
            </form>
          </main>
        </body>
      </html>
    </>
  );
}
