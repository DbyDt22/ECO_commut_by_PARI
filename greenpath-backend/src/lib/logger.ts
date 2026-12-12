// Minimal structured logging for the real-time server and safety events.
// One line per event. JSON lines when LOG_FORMAT=json or in production
// (easy to ship to a log service / `pm2 logs`), readable text otherwise.
type Level = 'info' | 'warn' | 'error';

const asJson = () => process.env.LOG_FORMAT === 'json' || process.env.NODE_ENV === 'production';

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const time = new Date().toISOString();
  const line = asJson()
    ? JSON.stringify({ time, level, event, ...fields })
    : `[${time}] ${level.toUpperCase()} ${event} ${Object.entries(fields)
        .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
        .join(' ')}`.trimEnd();
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
