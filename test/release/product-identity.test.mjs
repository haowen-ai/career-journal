import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

test('publishes CAREER JOURNAL as the primary repository, package, CLI, and Skill identity', async () => {
  const packageJson = JSON.parse(await readFile('package.json', 'utf8'));
  const [english, chinese, englishGuide, chineseGuide, skill] = await Promise.all([
    readFile('README.md', 'utf8'),
    readFile('README.zh-CN.md', 'utf8'),
    readFile('docs/getting-started.md', 'utf8'),
    readFile('docs/getting-started.zh-CN.md', 'utf8'),
    readFile('.agents/skills/career-journal/SKILL.md', 'utf8'),
  ]);

  assert.equal(packageJson.name, '@haowen-ai/career-journal');
  assert.equal(packageJson.repository.url, 'https://github.com/haowen-ai/career-journal.git');
  assert.equal(packageJson.bin['career-journal'], 'bin/career-journal.mjs');
  assert.deepEqual(Object.keys(packageJson.bin), ['career-journal']);
  await access('bin/career-journal.mjs');
  for (const launcher of ['career-journal', 'career-journal.cmd', 'jobops', 'jobops.cmd']) {
    await assert.rejects(access(launcher), { code: 'ENOENT' }, `root launcher ${launcher} was removed in 3.0`);
  }
  assert.match(skill, /^---\nname: career-journal\n/m);
  for (const readme of [english, chinese]) {
    assert.match(readme, /github\.com\/haowen-ai\/career-journal(?:\.git)?/);
    assert.doesNotMatch(readme, /github\.com\/(?!haowen-ai\/)[^/\s)]+\/career-journal/);
    assert.doesNotMatch(readme, /git clone [^\n]*job-search-ops/);
  }
  assert.match(englishGuide, /career-journal start/);
  assert.match(chineseGuide, /career-journal start/);
});
