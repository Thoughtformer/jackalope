// Reads the Terminal-Bench 4.1 submissions the same way every time. Usage: node collect.mjs > scores.json
import { readFile } from 'node:fs/promises';

const { sources } = JSON.parse(await readFile(new URL('../references/sources.json', import.meta.url), 'utf8'));
const source = sources.find((s) => s.id === 'terminal-bench');
const get = async (url) => {
  const response = await fetch(url, { headers: { 'User-Agent': 'jackalope-scout' }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  return response.json();
};

const files = (await get(source.url)).filter((f) => /-4-1-0-.*\.json$/.test(f.name));
const runs = await Promise.all(files.map(async (file) => {
  const { source_filter: f = {}, metrics: m = {}, metadata: d = {} } = await get(file.download_url);
  return {
    model: f.model_name, agent: file.name.match(/-(claude-code|codex|antigravity-cli|gemini-cli|grok-build)\b/)?.[1] ?? null, effort: f.reasoning_effort ?? null,
    date: d.date ?? null, score: m.accuracy, margin: m.accuracy_ci95_half_width ?? null,
    costUsd: m.total_cost_usd ?? null, tokens: m.total_tokens ?? null, secondsPerTask: m.avg_trial_duration_sec ?? null,
    url: file.download_url,
  };
}));
const results = runs.filter((r) => r.model && Number.isFinite(r.score)).sort((a, b) => b.score - a.score);
if (!results.length) throw new Error('No results read: the source changed shape. Fix this script before using old data.');
console.log(JSON.stringify({ source: source.id, asOf: new Date().toISOString().slice(0, 10), results }, null, 2));
