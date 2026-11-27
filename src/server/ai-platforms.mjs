import { readFile } from 'node:fs/promises';
import path from 'node:path';

// The AI talent platform list the dashboard status flow leaves out. A workspace
// file .career-journal/profile/ai-platforms.json replaces the built-in
// config/ai-platforms.json; both have the shape { rule, companies: [] }.
export async function loadAiPlatforms({ home, runtimeRoot }) {
  const candidates = [
    home ? path.join(path.resolve(home), '.career-journal', 'profile', 'ai-platforms.json') : null,
    path.join(runtimeRoot, 'config', 'ai-platforms.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    let text;
    try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const companies = JSON.parse(text)?.companies;
    if (!Array.isArray(companies) || companies.some((name) => typeof name !== 'string')) {
      throw new Error(`${file}: "companies" must be a list of company names`);
    }
    return companies;
  }
  return [];
}
