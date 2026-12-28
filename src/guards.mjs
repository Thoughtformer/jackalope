const SECRET_RULES = [
  { kind: 'private-key', regex: /-----BEGIN [^-]+PRIVATE KEY-----[\s\S]*?-----END [^-]+PRIVATE KEY-----/g, replacement: '[private key removed]' },
  { kind: 'provider-key', regex: /\b(?:sk-(?:or-v1-|ant-|proj-)?|xai-|AIza|gh[pousr]_|github_pat_|sk_live_|rk_live_|xox[baprs]-)[A-Za-z0-9_-]{16,}\b/g, replacement: '[credential removed]' },
  { kind: 'google-access-token', regex: /\bya29\.[A-Za-z0-9._-]{20,}/g, replacement: '[credential removed]' },
  { kind: 'google-refresh-token', regex: /\b1\/\/[A-Za-z0-9_-]{20,}/g, replacement: '[credential removed]' },
  { kind: 'aws-key', regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[credential removed]' },
  { kind: 'bearer-token', regex: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, replacement: 'Bearer [credential removed]' },
  { kind: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[credential removed]' },
  { kind: 'package-token', regex: /\b(?:npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,})/g, replacement: '[credential removed]' },
  {
    kind: 'url-password',
    regex: /(?<=\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@'"]{0,100}:)[^\s/@'"]{3,200}(?=@)/gi,
    replacement: '[credential removed]',
    accept: (value) => !isPlaceholder(value),
  },
  {
    // No leading \b, so GITHUB_TOKEN, DB_PASSWORD and OPENAI_API_KEY match too. Only the value is replaced.
    kind: 'secret-assignment',
    regex: /(?<key>api[_-]?key|secret(?:[_-]?access)?(?:[_-]?key)?|token|password|passwd)(?<separator>["']?\]?[ \t]*[:=][ \t]*)(?<quote>["'`]?)(?<value>(?<=["'`])[^\s"'`]+(?=["'`])|(?<!["'`])[^\s"'`,;&<>(){}[\]]+)/gid,
    replacement: '[credential removed]',
    accept: isAssignedSecret,
  },
];

function isPlaceholder(value) {
  return /^(?:[$%<[{*]|x+$|\.+$)|\$\{|^(?:your|my|example|placeholder|change[_-]?me|replace|dummy|fake|sample|redacted|insert|todo)(?:$|[_.-])|^(?:(?:current|new|old|confirm)[_-])?password$/i.test(value);
}

// Tells a written-out secret from ordinary code such as `password = input.value`.
function isAssignedSecret(value, match) {
  const { key, separator, quote } = match.groups;
  // Punctuation that ends a sentence is not part of the value: "password: refused."
  if (!quote) value = value.replace(/[.:]+$/, '');
  if (value.length < (/^pass/i.test(key) ? 8 : 16) || isPlaceholder(value)) return false;
  // A quoted name of an environment variable is a reference, not the secret.
  if (quote) return !/^[A-Z]+(?:_[A-Z]+)+$/.test(value);
  // A call or lookup: `token = makeToken(...)`, `token = headers[...]`.
  if (/^[([]/.test(match.input.slice(match.indices.groups.value[1]))) return false;
  // .env style (`NAME=value`) is always a literal value.
  if (separator === '=' && (key === key.toUpperCase() || !/[._]|[a-z][A-Z]/.test(value))) return true;
  // A name or property chain without digits, or with only short digit-bearing parts, is code.
  const parts = value.split(/\??\./);
  if (!parts.every((part) => /^[A-Za-z_$][\w$]*!?$/.test(part))) return true;
  if (parts.length > 1) return parts.some((part) => part.length >= 20 && /\d/.test(part));
  return /\d/.test(value);
}

// Each rule's matches as [start, end] of the text to remove.
function secretSpans(rule, text) {
  const spans = [];
  for (const match of text.matchAll(rule.regex)) {
    const [start, end] = match.indices?.groups?.value ?? [match.index, match.index + match[0].length];
    if (!rule.accept || rule.accept(text.slice(start, end), match)) spans.push([start, end]);
  }
  return spans;
}

export function redactSecrets(value) {
  let text = String(value ?? '');
  for (const rule of SECRET_RULES) {
    let next = '';
    let from = 0;
    for (const [start, end] of secretSpans(rule, text)) {
      next += text.slice(from, start) + rule.replacement;
      from = end;
    }
    text = next + text.slice(from);
  }
  return text;
}

export function scanSecrets(value) {
  const text = String(value ?? '');
  const findings = [];
  for (const rule of SECRET_RULES) {
    for (const [start, end] of secretSpans(rule, text)) {
      const raw = text.slice(start, end);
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
