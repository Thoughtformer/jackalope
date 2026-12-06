import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readOptional(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

async function allocate(directory, entry) {
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, 'counter.lock');
  let handle;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { handle = await open(lock, 'wx'); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await pause(100);
    }
  }
  if (!handle) throw new Error('Checkpoint counter is locked.');
  try {
    const file = path.join(directory, 'counter.json');
    const content = await readOptional(file);
    const previous = content ? JSON.parse(content).number : 0;
    if (!Number.isSafeInteger(previous) || previous < 0) throw new Error('Invalid checkpoint counter.');
    const number = previous + 1;
    const temporary = path.join(directory, `counter-${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify({ number }), { flag: 'wx' });
    try { await rename(temporary, file); }
    catch (error) { await unlink(temporary).catch(() => {}); throw error; }
    await appendFile(path.join(directory, 'index.jsonl'), JSON.stringify({ number, ...entry(number) }) + '\n');
    return number;
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

export async function createCheckpoint({ root, snapshot, subject, redact, now = new Date() }) {
  const project = path.resolve(root);
  const agent = path.join(project, '.agent');
  const archive = path.join(agent, 'archive');
  const userData = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'jackalope')
    : path.join(os.homedir(), '.local', 'share', 'jackalope');
  const safe = (value) => redact(String(value ?? ''));
  const title = safe(subject || 'checkpoint').replace(/[\r\n]+/g, ' ').slice(0, 120);
  const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
  const timestamp = now.toISOString().slice(0, 16).replace(':', '');
  const suffix = `${timestamp}_${slug(path.basename(project))}_${slug(title)}.md`;
  const previousTodo = await readOptional(path.join(agent, 'TODO.md'));
  const carried = previousTodo.split(/\r?\n/).filter((line) => /^\s*[-*] \[ \]/.test(line));
  let gitInfo = '';
  try {
    const [commits, diff] = await Promise.all([
      execute('git', ['log', '-5', '--format=%h %s'], { cwd: project, timeout: 10000, maxBuffer: 100000, windowsHide: true }),
      execute('git', ['diff', '--stat'], { cwd: project, timeout: 10000, maxBuffer: 100000, windowsHide: true }),
    ]);
    gitInfo = safe(`${commits.stdout}\n${diff.stdout}`).slice(0, 12000);
  } catch {}
  await mkdir(archive, { recursive: true });
  const paths = (number) => {
    const id = String(number).padStart(6, '0');
    return { context: `CTX-${id}_${suffix}`, todo: `TODO-${id}_${suffix}`, id };
  };
  const number = await allocate(userData, (value) => {
    const names = paths(value);
    return { project, timestamp: now.toISOString(), subject: title,
      context: path.join(archive, names.context), todo: path.join(archive, names.todo) };
  });
  const names = paths(number);
  const notes = (snapshot.notes ?? []).slice(-8).map((note) => `- ${safe(note.text).replace(/[\r\n]+/g, ' ').slice(0, 800)}`).join('\n');
  const jobs = (snapshot.jobs ?? []).filter((job) => !['completed', 'verified', 'cancelled', 'failed'].includes(job.status))
    .map((job) => `- ${safe(job.id)} · ${safe(job.status)} · ${safe(job.owner)}`).join('\n');
  const results = (snapshot.jobs ?? []).filter((job) => job.output).slice(-5)
    .map((job) => `### ${safe(job.id)}\n${safe(job.output).slice(0, 3000)}`).join('\n\n');
  const context = `---\ntodo: TODO-${names.id}\n---\n# Context\n\n## Goal\n${title}\n\n## Current state\n${gitInfo || 'No version-history summary available.'}\n\n## Decisions\n${notes || 'None recorded.'}\n\n## Pinned notes\n${notes || 'None recorded.'}\n\n## Last checkpoint\nCTX-${names.id}\n\n## Open jobs\n${jobs || 'None.'}\n\n## Recent results\n${results || 'None.'}\n\n## Next step\n${carried[0] ? safe(carried[0]) : 'Review the open work.'}\n`;
  const todo = `---\ncontext: CTX-${names.id}\n---\n# TODO\n\n${carried.map(safe).join('\n') || '- [ ] Review the open work.'}\n`;
  const contextPath = path.join(archive, names.context);
  const todoPath = path.join(archive, names.todo);
  await writeFile(contextPath, context, { flag: 'wx' });
  await writeFile(todoPath, todo, { flag: 'wx' });
  await writeFile(path.join(agent, 'CONTEXT.md'), context);
  await writeFile(path.join(agent, 'TODO.md'), todo);
  const touched = [];
  for (const filename of ['AGENTS.md', 'GEMINI.md']) {
    const file = path.join(project, filename);
    const content = await readOptional(file);
    const pointer = 'Read .agent/CONTEXT.md and .agent/TODO.md first.';
    if (content && !content.includes(pointer)) {
      await appendFile(file, `${content.endsWith('\n') ? '' : '\n'}${pointer}\n`);
      touched.push(file);
    }
  }
  return { number, contextPath, todoPath, touched };
}
