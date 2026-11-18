#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
// Replays the night verdict (src/funnel/coverage.mjs) over stored receipts, read-only (plan 2026-11-18).
//   node scripts/replay-night-health.mjs --db <career-journal.db> [--nights 14] [--out <file.md>] [--must-fail <date,date>]
// --must-fail exits 1 when one of those nights comes out anything but unhealthy.
// One night is the first daily run at or after 20:00 of its date. Review rows are not compared with today's state,
// so an old night is judged by what its own receipts recorded.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { openReadOnlyDatabase } from '../src/storage/database.mjs';
import { nightVerdict } from '../src/funnel/coverage.mjs';

const LABEL = { healthy: '健康', unhealthy: '不健康', in_progress: '进行中' };
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
export function selectNights(ids, count) {
  const byDate = new Map();
  for (const id of [...ids].sort()) {
    const match = /^daily-(\d{4}-\d{2}-\d{2})-(\d{4})$/.exec(id);
    if (match && match[2] >= '2000' && !byDate.has(match[1])) byDate.set(match[1], id);
  }
  return [...byDate.values()].slice(-count);
}
export function replay(db, { nights = 14 } = {}) {
  const ids = db.prepare("SELECT run_id FROM runs WHERE kind='daily'").all().map((row) => row.run_id);
  return selectNights(ids, nights).map((dailyRunId) => {
    const now = db.prepare('SELECT finished_at FROM runs WHERE run_id=?').get(dailyRunId).finished_at;
    return nightVerdict(db, { dailyRunId, now });
  });
}
export function renderReplay(results, { mustFail = [] } = {}) {
  const missed = mustFail.filter((date) => results.find((night) => night.runDate === date)?.verdict !== 'unhealthy');
  const lines = ['# 新健康逻辑回放', '', '只读回放每晚收据里的扫描、复核、邮件、清理和列表状态。当晚的队列违规、严格复核、租约、数据库大小属于实时检查，历史上无法重算，不在此表内。', '',
    ...(mustFail.length ? [`必须仍不健康的晚：${mustFail.join('、')}。核对结果：${missed.length ? `未通过（${missed.join('、')}）` : '全部仍不健康'}。`, ''] : []), `共 ${results.length} 晚：${results.filter((night) => night.verdict === 'healthy').length} 晚健康，${results.filter((night) => night.verdict === 'unhealthy').length} 晚不健康。`, '',
    '| 晚 | 运行 | 结论 | 列表（读全 / 浏览器已读 / 待补读 / 外部 / 失败） | 不健康原因 | 外部项与提醒 |', '|---|---|---|---|---|---|'];
  for (const night of results) {
    const c = night.coverage?.counts;
    const notes = [...night.externals, ...night.warnings].map((entry) => entry.text);
    lines.push(`| ${night.runDate} | ${night.runId} | ${LABEL[night.verdict]} | ${c ? `${c.complete} / ${c.browser_read} / ${c.browser_pending} / ${c.external_down} / ${c.failed}` : '无列表记录'} | ${cell(night.failures.map((entry) => entry.text).join('；')) || '无'} | ${cell(notes.slice(0, 6).join('；') + (notes.length > 6 ? `；另 ${notes.length - 6} 条` : '')) || '无'} |`);
  }
  return `${lines.join('\n')}\n`;
}
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { values } = parseArgs({ options: { db: { type: 'string' }, nights: { type: 'string', default: '14' }, out: { type: 'string' }, 'must-fail': { type: 'string', default: '' } } });
  if (!values.db) throw new Error('--db is required');
  const db = openReadOnlyDatabase(values.db);
  try {
    const results = replay(db, { nights: Number(values.nights) });
    const mustFail = values['must-fail'].split(',').map((date) => date.trim()).filter(Boolean);
    const text = renderReplay(results, { mustFail });
    if (values.out) writeFileSync(values.out, text); else process.stdout.write(text);
    if (mustFail.some((date) => results.find((night) => night.runDate === date)?.verdict !== 'unhealthy')) process.exitCode = 1;
  } finally { db.close(); }
}
