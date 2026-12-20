import { SESSION_DURATION_DAYS } from '../lib/auth';
import { inputClass } from './components';
import { PageDocument } from './document';

export function LoginPage({ error, next }: { error?: string; next?: string }) {
  return (
    <PageDocument title="Sign in · not-brainrot" bodyClass="flex items-center justify-center px-4">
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
    </PageDocument>
  );
}
