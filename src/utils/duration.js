const UNIT_MS = {
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

/**
 * Parse human-readable durations such as `10m`, `1h`, `7d` (also combined
 * forms like `1h30m`) into milliseconds. Returns null if unparseable.
 * Kept dependency-free so the Vercel serverless bundle (api/discord.js)
 * never pulls in gateway-only modules (logger/database) via timeout.js.
 */
export function parseDuration(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;

  const pattern = /(\d+)(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)/g;
  let match;
  let consumed = '';
  let total = 0;
  while ((match = pattern.exec(text)) !== null) {
    consumed += match[0];
    total += Number(match[1]) * UNIT_MS[match[2]];
  }
  if (consumed !== text || total <= 0) return null;
  return total;
}
