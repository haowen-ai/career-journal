import path from 'node:path';

export const DAILY_DEFAULTS = Object.freeze({ lang: 'en', reportDir: null, notify: false, notifyTitle: '', summary: true, after: Object.freeze([]) });
const LANGS = ['en', 'zh'];

// config.json `daily`: every key optional. reportDir is absolute or relative to the home; unset means
// <home>/.career-journal/reports. after is one argv array run once the receipt is final.
export function dailySettings(config, home) {
  const daily = { ...DAILY_DEFAULTS, ...(config.daily ?? {}) };
  if (!LANGS.includes(daily.lang)) throw new Error(`daily.lang must be one of ${LANGS.join(', ')}`);
  if (daily.reportDir !== null && (typeof daily.reportDir !== 'string' || !daily.reportDir.trim())) throw new Error('daily.reportDir must be a path');
  for (const key of ['notify', 'summary']) if (typeof daily[key] !== 'boolean') throw new Error(`daily.${key} must be true or false`);
  if (typeof daily.notifyTitle !== 'string') throw new Error('daily.notifyTitle must be a string');
  if (!Array.isArray(daily.after) || daily.after.some((arg) => typeof arg !== 'string' || !arg)) throw new Error('daily.after must be an argv array');
  const root = path.join(path.resolve(home), '.career-journal');
  return { ...daily, after: [...daily.after], reportDir: daily.reportDir === null ? path.join(root, 'reports') : path.resolve(home, daily.reportDir) };
}
