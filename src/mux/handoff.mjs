import fs from 'node:fs/promises';
import path from 'node:path';
import { assertInsideProject, assertValidMuxId, generateTaskId, validateEnvelope } from './envelope.mjs';

export const packetRoles = {
  review: { template: 'claude-review', account_role: 'reviewer' },
  write: { template: 'claude-writing', account_role: 'writer' },
  scout: { template: 'grok-scout', account_role: 'scout' },
  research: { template: 'gemini-chat-request', account_role: 'researcher' },
};

export function parseChatTemplates(markdown) {
  const templates = new Map();
  const sections = markdown.replace(/\r\n/g, '\n').split(/^## template: (\S+)[ \t]*$/m);
  for (let i = 1; i < sections.length; i += 2) {
    const block = sections[i + 1].match(/^```text[ \t]*\n([\s\S]*?)\n```[ \t]*$/m);
    if (block) templates.set(sections[i], block[1]);
  }
  return templates;
}

function trimDiff(diff, owned) {
  return String(diff ?? '').split(/(?=^diff --git )/m).filter((block) => {
    const paths = [...block.matchAll(/^(?:--- a\/|\+\+\+ b\/)(.+)$/gm)].map((match) => match[1].trim());
    return paths.length > 0 && paths.every((file) => owned.some((glob) => path.matchesGlob(file, glob)));
  }).join('').trim();
}

export function composePacket(role, task, inputs, account, templates, maxChars, roles = packetRoles) {
  const config = Object.hasOwn(roles, role) ? roles[role] : null;
  if (!config || account.role !== config.account_role) {
    throw new Error('Account does not support this packet role');
  }
  const preferencesId = account.provider === 'gemini' ? 'gemini-chat-preferences' : `${account.provider}-preferences`;
  const preferences = templates.get(preferencesId) ?? templates.get('generic-preferences');
  const template = templates.get(config.template);
  if (!preferences || !template) throw new Error('Required chat template is missing');

  const values = { goal: task.goal, ...inputs };
  values.diff = trimDiff(inputs.diff, task.own_only ?? []);
  values.acceptance_output = String(inputs.acceptance_output ?? '').split(/\r?\n/)
    .filter((line) => inputs.acceptance_passed
      ? /^\s*(?:#\s*|ℹ\s*)?(?:tests|pass|fail)\s+\d+\s*$/i.test(line)
      : /^(?:\s*not ok\b|\s*(?:error|fail(?:ed|ure)?|assertionerror)\s*:|\s*[✖×])/i.test(line))
    .join('\n');
  const render = () => `${preferences}\n\n${template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '')}`;
  const length = render().length;
  for (const key of new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]))) {
    const over = render().length - maxChars;
    if (over <= 0) break;
    if (values[key]) values[key] = String(values[key]).slice(0, Math.max(0, String(values[key]).length - over));
  }
  const text = render();
  if (text.length > maxChars) throw new Error(`Packet cap is below the minimum template size (${text.length} characters)`);
  return { text, warning: text.length < length ? `Packet trimmed to ${text.length} characters` : null };
}

export async function storePacket(project, taskId, accountId, text) {
  assertValidMuxId(taskId);
  assertValidMuxId(accountId, 'account');
  const dir = path.join(project, '.agent', 'handoffs', taskId);
  await assertInsideProject(project, dir);
  await fs.mkdir(dir, { recursive: true });
  await assertInsideProject(project, dir);
  const entries = await fs.readdir(dir);
  const seq = Math.max(0, ...entries.map((name) => Number(name.match(/^(\d+)-/)?.[1] ?? 0))) + 1;
  const stem = path.join(dir, `${seq}-${accountId}`);
  await assertInsideProject(project, `${stem}.packet.md`);
  await fs.writeFile(`${stem}.packet.md`, text, { flag: 'wx' });
  await fs.writeFile(`${stem}.status`, 'composed');
  return `${stem}.packet.md`;
}

export async function importReply(project, packetPath, reply) {
  const root = path.resolve(project, '.agent', 'handoffs');
  const [parent, file, extra] = path.relative(root, packetPath).split(path.sep);
  if (!parent || parent === '..' || !file || extra || !/^\d+-[\w-]+\.packet\.md$/.test(file)) {
    throw new Error('Provide a stored packet path inside this project');
  }
  if (!reply.trim()) throw new Error('Reply is empty');
  const packet = await fs.readFile(packetPath, 'utf8');
  const stem = packetPath.slice(0, -'.packet.md'.length);
  const replyPath = `${stem}.reply.md`;
  await fs.writeFile(replyPath, reply, { flag: 'wx' });
  await fs.writeFile(`${stem}.status`, 'replied');

  let offer = null;
  if (packet.includes('\n\nRole: reviewer.')) {
    const files = [...new Set([...reply.matchAll(/(?:`([^\n`]+)`|(?:^|[\s(])((?:[\w.\-]+[\\/])*[\w.\-]+\.[\w]+))(?::\d+(?:-\d+)?)?/gm)]
      .map((match) => (match[1] ?? match[2]).replace(/:\d+(?:-\d+)?$/, '').replaceAll('\\', '/'))
      .filter((file) => /^(?:[\w.-]+\/)*[\w.-]+\.[\w]+$/.test(file) && !file.split('/').includes('..')))];
    if (files.length) offer = {
      type: 'Fix', goal: 'Address review findings', own_only: files, acceptance: [],
      stop_when: 'Acceptance passes', prior_report: replyPath,
    };
  } else if (packet.includes("\n\nTopic:")) {
    const handoff = reply.trimEnd().split(/\r?\n/).at(-1).match(/^Hand off:\s*(\S.*)$/i);
    if (handoff) offer = {
      type: 'Explore', goal: handoff[1], own_only: [], stop_when: 'Write findings to .agent/findings.md',
    };
  }
  if (offer) {
    offer.id = generateTaskId(offer.goal);
    offer.parent = parent;
    offer.parallel = false;
    offer.swarm = false;
  }
  return { replyPath, offer, needsHuman: offer ? validateEnvelope(offer).errors : [] };
}
