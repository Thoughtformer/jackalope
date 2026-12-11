const SECRET_RULES = [
  { kind: 'private-key', regex: /-----BEGIN [^-]+PRIVATE KEY-----[\s\S]*?-----END [^-]+PRIVATE KEY-----/g, replacement: '[private key removed]' },
  { kind: 'provider-key', regex: /\b(?:sk-(?:or-v1-|ant-|proj-)?|xai-|AIza|gh[pousr]_|github_pat_|sk_live_|rk_live_|xox[baprs]-)[A-Za-z0-9_-]{16,}\b/g, replacement: '[credential removed]' },
  { kind: 'google-access-token', regex: /\bya29\.[A-Za-z0-9._-]{20,}/g, replacement: '[credential removed]' },
  { kind: 'google-refresh-token', regex: /\b1\/\/[A-Za-z0-9_-]{20,}/g, replacement: '[credential removed]' },
  { kind: 'aws-key', regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[credential removed]' },
  { kind: 'bearer-token', regex: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, replacement: 'Bearer [credential removed]' },
  { kind: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[credential removed]' },
  { kind: 'secret-assignment', regex: /\b(?:api_key|apikey|secret_key|access_token|auth_token|refresh_token|token|password)\s*[:=]\s*(?:'([A-Za-z0-9._~+/=-]{16,})'|"([A-Za-z0-9._~+/=-]{16,})"|[A-Za-z0-9._~+/=-]{16,})/gi, replacement: '[credential removed]' },
];

export function redactSecrets(value) {
  let text = String(value ?? '');
  for (const rule of SECRET_RULES) {
    text = text.replace(rule.regex, rule.replacement);
  }
  return text;
}

export function scanSecrets(value) {
  const text = String(value ?? '');
  const findings = [];
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(text)) !== null) {
      const raw = match[0];
      const preview = raw.length > 10 ? `${raw.slice(0, 6)}...` : '***';
      findings.push({ kind: rule.kind, preview });
      if (findings.length >= 25) return findings;
    }
  }
  return findings;
}

function addedDiffLines(diffText) {
  return String(diffText ?? '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .join('\n');
}

function globToRegExp(rawPattern) {
  const pattern = rawPattern.replace(/\*{3,}/g, '**').replace(/(?:\*\*\/)+/g, '**/');
  let regex = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 2;
        } else {
          regex += '.*';
          i += 1;
        }
      } else {
        regex += '[^/]*';
      }
    } else if (ch === '?') {
      regex += '[^/]';
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  regex += '$';
  return new RegExp(regex, 'i');
}

export function matchesPathPattern(filePath, pattern) {
  const cleanFile = String(filePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  const cleanPat = String(pattern ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!cleanFile || !cleanPat) return false;
  if (/[*?]/.test(cleanPat)) {
    return globToRegExp(cleanPat).test(cleanFile);
  }
  const lowerFile = cleanFile.toLowerCase();
  const lowerPat = cleanPat.toLowerCase();
  if (lowerPat.endsWith('/')) {
    return lowerFile.startsWith(lowerPat) || lowerFile === lowerPat.slice(0, -1);
  }
  if (!lowerPat.includes('/')) {
    return lowerFile === lowerPat || lowerFile.startsWith(`${lowerPat}/`) || lowerFile.endsWith(`/${lowerPat}`);
  }
  return lowerFile === lowerPat || lowerFile.startsWith(`${lowerPat}/`);
}

export function checkMergeGuards({
  changedPaths = [],
  diffText = '',
  profile = null,
  verifyResult = null,
  requireVerify,
} = {}) {
  const violations = [];
  const protectedPaths = profile?.protectedPaths ?? [];
  const ownedPaths = profile?.ownedPaths ?? [];
  const mustVerify = requireVerify ?? Boolean(profile?.requireVerifyBeforeMerge);

  for (const file of changedPaths) {
    const blockedBy = protectedPaths.find((pat) => matchesPathPattern(file, pat));
    if (blockedBy) {
      violations.push(`Protected path blocked: ${file} (matches ${blockedBy})`);
    }
    if (ownedPaths.length > 0 && !ownedPaths.some((pat) => matchesPathPattern(file, pat))) {
      violations.push(`Path outside owned_paths: ${file}`);
    }
  }

  const secretHits = scanSecrets(addedDiffLines(diffText));
  for (const hit of secretHits) {
    violations.push(`Potential secret detected in diff (${hit.kind}: ${hit.preview})`);
  }

  if (mustVerify && !verifyResult?.passed) {
    violations.push('Verification check must pass before merging (require_verify_before_merge = true).');
  }

  return { ok: violations.length === 0, violations };
}
