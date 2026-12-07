import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRoutingToml } from './mux/router.mjs';

export const DEFAULT_PROTECTED_PATHS = [
  '.github/',
  'jackalope.toml',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
];

function cleanPathList(value, fieldName) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50 || value.some((v) => typeof v !== 'string' || !v.trim() || v.includes('..') || v.startsWith('/') || v.includes('\\'))) {
    throw new Error(`Invalid ${fieldName} in jackalope.toml: expected relative path strings.`);
  }
  return value.map((v) => v.trim());
}

function cleanStringArray(value, fieldName, { max = 20, maxLen = 200 } = {}) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim() || v.length > maxLen)) {
    throw new Error(`Invalid ${fieldName} in jackalope.toml.`);
  }
  return value.map((v) => v.trim());
}

export function parseProjectProfile(tomlText) {
  const parsed = parseRoutingToml(tomlText);
  const raw = parsed.project && typeof parsed.project === 'object' ? { ...parsed, ...parsed.project } : parsed;

  const verifyCommand = cleanStringArray(raw.verify_command, 'verify_command', { max: 20, maxLen: 200 });
  if (verifyCommand.length && /[\r\n\0]/.test(verifyCommand.join(''))) {
    throw new Error('Invalid control characters in verify_command.');
  }

  const agents = cleanStringArray(raw.agents, 'agents', { max: 12, maxLen: 64 });
  const customProtected = raw.protected_paths !== undefined
    ? cleanPathList(raw.protected_paths, 'protected_paths')
    : [];
  const protectedPaths = [...new Set([...DEFAULT_PROTECTED_PATHS, ...customProtected])];
  const ownedPaths = cleanPathList(raw.owned_paths, 'owned_paths');
  const requireVerifyBeforeMerge = raw.require_verify_before_merge === true;
  const layout = typeof raw.layout === 'string' && raw.layout.trim() ? raw.layout.trim().slice(0, 80) : null;

  return {
    verifyCommand: verifyCommand.length ? verifyCommand : null,
    agents,
    protectedPaths,
    ownedPaths,
    requireVerifyBeforeMerge,
    layout,
  };
}

export function loadProjectProfile(root) {
  const file = join(root, 'jackalope.toml');
  if (!existsSync(file)) {
    return {
      found: false,
      path: file,
      verifyCommand: null,
      agents: [],
      protectedPaths: [...DEFAULT_PROTECTED_PATHS],
      ownedPaths: [],
      requireVerifyBeforeMerge: false,
      layout: null,
    };
  }
  const content = readFileSync(file, 'utf8');
  return {
    found: true,
    path: file,
    ...parseProjectProfile(content),
  };
}
