import fs from 'node:fs/promises';
import path from 'node:path';

export const TASK_TYPES = ['Build', 'Fix', 'Explore', 'Review'];

const VALID_TYPE_SET = new Set(TASK_TYPES);

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function slugify(text) {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'task';
}

export function generateTaskId(slug, now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const stamp = [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
  ].join('') + '-' + pad2(date.getHours()) + pad2(date.getMinutes());
  return `${stamp}-${slugify(slug)}`;
}

function isValidMuxId(id) {
  return typeof id === 'string' && /^[\w-]+$/.test(id);
}

export function assertValidMuxId(id, label = 'task') {
  if (!isValidMuxId(id)) throw new Error(`Invalid ${label} id`);
  return id;
}

export async function assertInsideProject(projectDir, targetPath) {
  const projectReal = await fs.realpath(path.resolve(projectDir));
  let current = path.resolve(targetPath);
  const missing = [];
  while (true) {
    try {
      const real = await fs.realpath(current);
      const resolved = missing.length ? path.resolve(real, ...missing) : real;
      const rel = path.relative(projectReal, resolved);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Refusing path outside the project');
      return resolved;
    } catch (error) {
      if (error?.message === 'Refusing path outside the project') throw error;
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw new Error('Refusing path outside the project');
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function envelopePath(projectDir, taskId) {
  assertValidMuxId(taskId);
  return path.join(projectDir, '.agent', 'tasks', taskId, 'envelope.md');
}

export function failureReportPath(projectDir, taskId) {
  assertValidMuxId(taskId);
  return path.join(projectDir, '.agent', 'tasks', taskId, 'failure.md');
}

function stripInlineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitTopLevel(text, delimiter = ',') {
  const parts = [];
  let current = '';
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        current += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === delimiter && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function parseYamlScalar(raw) {
  const value = raw.trim();
  if (!value || value === 'null' || value === '~') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);

  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }

  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((item) => parseYamlScalar(item));
  }

  if (value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const pair of splitTopLevel(inner, ',')) {
      const colon = pair.indexOf(':');
      if (colon === -1) continue;
      const key = pair.slice(0, colon).trim();
      const val = pair.slice(colon + 1).trim();
      obj[key] = parseYamlScalar(val);
    }
    return obj;
  }

  return value;
}

export function parseYamlFrontMatter(yamlText) {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const data = {};
  let currentKey = null;
  let currentMode = null; // 'array' | 'object'

  for (const rawLine of lines) {
    const cleaned = stripInlineComment(rawLine);
    if (!cleaned.trim()) continue;

    const indent = cleaned.length - cleaned.trimStart().length;
    const trimmed = cleaned.trim();

    if (indent > 0 && currentKey) {
      if (trimmed.startsWith('- ')) {
        if (currentMode !== 'array') {
          data[currentKey] = [];
          currentMode = 'array';
        }
        data[currentKey].push(parseYamlScalar(trimmed.slice(2)));
        continue;
      }
      const nestedColon = trimmed.indexOf(':');
      if (nestedColon !== -1) {
        if (currentMode !== 'object') {
          data[currentKey] = {};
          currentMode = 'object';
        }
        const subKey = trimmed.slice(0, nestedColon).trim();
        const subVal = trimmed.slice(nestedColon + 1).trim();
        data[currentKey][subKey] = parseYamlScalar(subVal);
        continue;
      }
    }

    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const key = trimmed.slice(0, colon).trim();
    const rest = trimmed.slice(colon + 1).trim();
    if (!rest) {
      currentKey = key;
      currentMode = null;
      data[key] = null;
    } else {
      currentKey = null;
      currentMode = null;
      data[key] = parseYamlScalar(rest);
    }
  }

  return data;
}

export function parseEnvelope(markdownText) {
  const normalized = String(markdownText ?? '').replace(/\r\n/g, '\n');
  let yamlBlock = normalized;
  let body = '';

  if (normalized.startsWith('---\n') || normalized.startsWith('---\r\n')) {
    const endMatch = /\n---[ \t]*(?:\n|$)/.exec(normalized.slice(3));
    if (endMatch) {
      const yamlEnd = 3 + endMatch.index;
      yamlBlock = normalized.slice(4, yamlEnd);
      body = normalized.slice(yamlEnd + endMatch[0].length).trim();
    }
  }

  const fields = parseYamlFrontMatter(yamlBlock);
  return {
    id: fields.id ?? null,
    type: fields.type ?? null,
    goal: fields.goal ?? null,
    own_only: Array.isArray(fields.own_only) ? fields.own_only : [],
    do_not_touch: Array.isArray(fields.do_not_touch) ? fields.do_not_touch : [],
    acceptance: Array.isArray(fields.acceptance) ? fields.acceptance : [],
    stop_when: fields.stop_when ?? null,
    refactor_allowed: fields.refactor_allowed ?? null,
    parallel: Boolean(fields.parallel),
    swarm: Boolean(fields.swarm),
    caps: fields.caps && typeof fields.caps === 'object' ? fields.caps : null,
    route: fields.route ?? null,
    parent: fields.parent ?? null,
    ...(fields.signal !== undefined ? { signal: fields.signal } : {}),
    ...(Array.isArray(fields.tags) ? { tags: fields.tags } : {}),
    ...(body ? { body } : {}),
  };
}

function formatYamlValue(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatYamlValue(item)).join(', ')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => `${k}: ${formatYamlValue(v)}`);
    return `{ ${entries.join(', ')} }`;
  }
  return JSON.stringify(String(value));
}

export function serializeEnvelope(envelope, body = envelope.body || '') {
  const lines = [
    '---',
    `id: ${envelope.id ?? ''}`,
    `type: ${envelope.type ?? ''}`,
    `goal: ${formatYamlValue(envelope.goal ?? '')}`,
    `own_only: ${formatYamlValue(envelope.own_only ?? [])}`,
    `do_not_touch: ${formatYamlValue(envelope.do_not_touch ?? [])}`,
    `acceptance: ${formatYamlValue(envelope.acceptance ?? [])}`,
    `stop_when: ${formatYamlValue(envelope.stop_when ?? '')}`,
    `refactor_allowed: ${formatYamlValue(envelope.refactor_allowed ?? null)}`,
    `parallel: ${Boolean(envelope.parallel)}`,
    `swarm: ${Boolean(envelope.swarm)}`,
  ];
  if (envelope.caps) lines.push(`caps: ${formatYamlValue(envelope.caps)}`);
  if (envelope.route !== undefined) lines.push(`route: ${formatYamlValue(envelope.route)}`);
  lines.push(`parent: ${formatYamlValue(envelope.parent ?? null)}`);
  if (envelope.signal) lines.push(`signal: ${envelope.signal}`);
  if (Array.isArray(envelope.tags) && envelope.tags.length > 0) {
    lines.push(`tags: ${formatYamlValue(envelope.tags)}`);
  }
  lines.push('---');
  const trimmedBody = String(body ?? '').trim();
  return trimmedBody ? `${lines.join('\n')}\n\n${trimmedBody}\n` : `${lines.join('\n')}\n`;
}

export function validateEnvelope(envelope) {
  const errors = [];
  if (!envelope || typeof envelope !== 'object') {
    return { valid: false, errors: ['Envelope must be an object'] };
  }

  if (envelope.id !== null && envelope.id !== undefined && !isValidMuxId(envelope.id)) {
    errors.push('Invalid task id');
  }
  if (envelope.parent !== null && envelope.parent !== undefined && !isValidMuxId(envelope.parent)) {
    errors.push('Invalid parent id');
  }

  if (typeof envelope.type !== 'string' || !VALID_TYPE_SET.has(envelope.type)) {
    errors.push(`type must be one of: ${TASK_TYPES.join(', ')}`);
  }

  if (typeof envelope.goal !== 'string' || !envelope.goal.trim()) {
    errors.push('goal is required');
  }

  if (typeof envelope.stop_when !== 'string' || !envelope.stop_when.trim()) {
    errors.push('stop_when is required');
  }

  if (envelope.type === 'Build' || envelope.type === 'Fix') {
    const validAcceptance = Array.isArray(envelope.acceptance)
      && envelope.acceptance.length > 0
      && envelope.acceptance.every((item) => typeof item === 'string' && item.trim().length > 0);
    if (!validAcceptance) {
      errors.push(`acceptance is required for ${envelope.type} tasks`);
    }
  }

  if (envelope.caps !== null && envelope.caps !== undefined) {
    if (typeof envelope.caps !== 'object' || Array.isArray(envelope.caps)) {
      errors.push('caps must be an object');
    } else {
      for (const field of ['max_turns', 'max_tool_calls', 'max_minutes']) {
        const val = envelope.caps[field];
        if (val !== undefined && val !== null && (typeof val !== 'number' || !Number.isFinite(val) || val <= 0)) {
          errors.push(`caps.${field} must be a positive number`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function assertValidEnvelope(envelope) {
  const result = validateEnvelope(envelope);
  if (!result.valid) {
    throw new Error(`Invalid task envelope: ${result.errors.join('; ')}`);
  }
  return envelope;
}

export function renderEnvelopeMessage(envelope, {
  caps = null,
  priorFailurePath = null,
} = {}) {
  assertValidEnvelope(envelope);
  const effectiveCaps = {
    max_turns: caps?.max_turns ?? envelope.caps?.max_turns ?? null,
    max_tool_calls: caps?.max_tool_calls ?? envelope.caps?.max_tool_calls ?? null,
    max_minutes: caps?.max_minutes ?? envelope.caps?.max_minutes ?? null,
  };

  const ownOnly = Array.isArray(envelope.own_only) && envelope.own_only.length > 0
    ? envelope.own_only.join(', ')
    : 'none';
  const doNotTouch = Array.isArray(envelope.do_not_touch) && envelope.do_not_touch.length > 0
    ? envelope.do_not_touch.join(', ')
    : 'none';
  const acceptance = Array.isArray(envelope.acceptance) && envelope.acceptance.length > 0
    ? envelope.acceptance.join('; ')
    : 'none';

  const capParts = [];
  if (effectiveCaps.max_turns != null) capParts.push(`max ${effectiveCaps.max_turns} turns`);
  if (effectiveCaps.max_tool_calls != null) capParts.push(`${effectiveCaps.max_tool_calls} tool calls`);
  if (effectiveCaps.max_minutes != null) capParts.push(`${effectiveCaps.max_minutes} minutes`);
  const capSummary = capParts.length > 0 ? capParts.join(', ') : 'default';

  const lines = [
    'TASK ENVELOPE',
    `Type: ${envelope.type}`,
    `Goal: ${envelope.goal.trim()}`,
    `Own only: ${ownOnly}`,
    `Do not touch: ${doNotTouch}`,
    `Acceptance: ${acceptance}`,
    `Stop when: ${envelope.stop_when.trim()}`,
  ];

  if (envelope.refactor_allowed) {
    lines.push(`Refactor allowed: ${envelope.refactor_allowed}`);
  }

  lines.push(
    `Caps: ${capSummary}. Parallel: ${envelope.parallel ? 'yes' : 'no'}. Swarm: ${envelope.swarm ? 'yes' : 'no'}.`,
    'Rule: make the smallest change that fully solves the task. No extra abstractions, fallbacks, defensive guards, refactors, or features unless strictly required.',
    'If blocked, or if scope must grow: stop and ask.',
  );

  if (envelope.parent) {
    const failurePath = priorFailurePath || path.join('.agent', 'tasks', String(envelope.parent), 'failure.md');
    lines.push(`Prior failure report: ${failurePath}. Start from it. Do not rediscover.`);
  }

  return lines.join('\n');
}

export async function readEnvelope(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  return parseEnvelope(raw);
}

export async function writeEnvelope(projectDir, envelope, body = envelope.body || '') {
  const id = envelope.id ?? generateTaskId(envelope.goal || envelope.type || 'task');
  assertValidMuxId(id);
  if (envelope.parent !== null && envelope.parent !== undefined) assertValidMuxId(envelope.parent, 'parent');
  const full = { ...envelope, id };
  const target = envelopePath(projectDir, id);
  await assertInsideProject(projectDir, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await assertInsideProject(projectDir, target);
  await fs.writeFile(target, serializeEnvelope(full, body), 'utf8');
  return { id, path: target, envelope: full };
}
