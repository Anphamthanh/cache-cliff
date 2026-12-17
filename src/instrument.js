// Loaded with `node --import ./src/instrument.js` so Sentry starts before anything else.
// With no SENTRY_DSN set, the SDK stays disabled and the agent still runs (spans become no-ops).
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.SENTRY_ENVIRONMENT || 'local',
  release: 'cache-cliff@1.0.0',
  tracesSampleRate: 1.0,
  // Prompts and tool output are set on spans by hand in src/agent.js (the corpus is public code),
  // so no request or user data needs to be captured automatically.
  sendDefaultPii: false,
});
