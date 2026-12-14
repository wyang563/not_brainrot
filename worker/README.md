# Cloudflare Workers

Standalone Cloudflare Workers supporting `not-brainrot` on Fly.io. Excluded from the Fly Docker image via `.dockerignore`.

- **`worker/cron/`** (`not-brainrot-cron`): Hourly jittered feed-refresh scheduler (`POST https://not-brainrot.fly.dev/api/feed-items/refresh`).
- **`worker/led-doorbell/`** (`not-brainrot-led-doorbell`): Durable Object doorbell (`GET/POST /wake`) that lets the ESP32-S3 LED display poll Cloudflare while Fly.io stays stopped at `$0` when Board Power is OFF.

## Deploying

```bash
# Feed refresh cron worker (set CRON_SECRET Cloudflare secret when APP_PASSWORD is enabled on Fly)
cd worker/cron && npx wrangler deploy

# LED doorbell worker (requires LED_AUTH_TOKEN Cloudflare secret)
cd worker/led-doorbell && npx wrangler deploy
```
