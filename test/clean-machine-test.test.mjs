import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { removeTemp } from './remove-temp.mjs';

const repoRoot = path.resolve('.');
const wsbPath = path.join(repoRoot, 'test', 'clean-machine', 'jackalope-clean.wsb');
const setupPath = path.join(repoRoot, 'test', 'clean-machine', 'sandbox-setup.ps1');
const makeScriptPath = path.join(repoRoot, 'desktop', 'make-clean-machine-test.ps1');
const docPath = path.join(repoRoot, 'docs', 'CLEAN-MACHINE-TEST.md');

/**
 * Lightweight strict XML well-formedness check that works cross-platform (no external deps).
 */
function assertWellFormedXml(xml) {
  const cleaned = xml
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[^?]*\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  assert.ok(cleaned.startsWith('<') && cleaned.endsWith('>'), 'XML must start with < and end with >');

  const stack = [];
  const tagRe = /<(\/)?([A-Za-z_][\w.-]*)(\s[^<>]*)?(\/)?>/g;
  let lastIndex = 0;
  let rootCount = 0;
  let match;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const between = cleaned.slice(lastIndex, match.index);
    assert.ok(!/[<>]/.test(between), `Unexpected raw angle bracket in text node: ${between}`);
    lastIndex = tagRe.lastIndex;

    const [, isClosing, tagName, , isSelfClosing] = match;
    if (isClosing) {
      assert.ok(stack.length > 0, `Unexpected closing tag </${tagName}>`);
      const open = stack.pop();
      assert.equal(open, tagName, `Mismatched XML tags: <${open}> closed by </${tagName}>`);
    } else if (!isSelfClosing) {
      if (stack.length === 0) rootCount += 1;
      stack.push(tagName);
    } else if (stack.length === 0) {
      rootCount += 1;
    }
  }

  const trailing = cleaned.slice(lastIndex).trim();
  assert.equal(trailing, '', `Unexpected trailing content after root element: ${trailing}`);
  assert.equal(stack.length, 0, `Unclosed XML tags: ${stack.join(', ')}`);
  assert.equal(rootCount, 1, `Expected exactly 1 root XML element, found ${rootCount}`);
}

test('jackalope-clean.wsb template is valid XML with required read-only mappings, settings, and LogonCommand', async () => {
  const xml = await fs.readFile(wsbPath, 'utf8');
  assertWellFormedXml(xml);

  assert.match(xml, /<Configuration>[\s\S]*<\/Configuration>/);
  assert.match(xml, /<VGpu>\s*Disable\s*<\/VGpu>/);
  assert.match(xml, /<Networking>\s*Enable\s*<\/Networking>/);
  assert.match(xml, /<ClipboardRedirection>\s*Enable\s*<\/ClipboardRedirection>/);
  assert.match(xml, /<ProtectedClient>\s*Disable\s*<\/ProtectedClient>/);
  assert.match(xml, /<MemoryInMB>\s*6144\s*<\/MemoryInMB>/);

  // Placeholder tokens instead of hardcoded developer paths
  assert.ok(xml.includes('__JACKALOPE_RELEASE_DIR__'), 'Template must use __JACKALOPE_RELEASE_DIR__ placeholder');
  assert.ok(xml.includes('__JACKALOPE_SCRIPTS_DIR__'), 'Template must use __JACKALOPE_SCRIPTS_DIR__ placeholder');
  assert.doesNotMatch(xml, /C:\\Projects\\/i, 'Template must not contain developer machine paths');

  // Every MappedFolder block must explicitly set <ReadOnly>true</ReadOnly>
  const mappedFolders = [...xml.matchAll(/<MappedFolder>([\s\S]*?)<\/MappedFolder>/g)].map((m) => m[1]);
  assert.ok(mappedFolders.length >= 2, 'Expected at least 2 MappedFolder entries (release ZIP + scripts)');
  for (const folderXml of mappedFolders) {
    assert.match(folderXml, /<ReadOnly>\s*true\s*<\/ReadOnly>/, 'Every mapped folder must be ReadOnly=true');
  }

  // ZIP folder maps to WDAGUtilityAccount Downloads
  assert.ok(
    mappedFolders.some(
      (f) => f.includes('__JACKALOPE_RELEASE_DIR__') && f.includes('C:\\Users\\WDAGUtilityAccount\\Downloads')
    ),
    'Release ZIP folder must map to C:\\Users\\WDAGUtilityAccount\\Downloads'
  );

  // LogonCommand runs sandbox-setup.ps1 from mapped scripts folder
  assert.match(
    xml,
    /<LogonCommand>\s*<Command>[\s\S]*powershell\.exe[\s\S]*sandbox-setup\.ps1[\s\S]*<\/Command>\s*<\/LogonCommand>/i
  );

  // On Windows, also verify with .NET System.Xml parser via PowerShell
  if (process.platform === 'win32') {
    execFileSync(
      'pwsh',
      ['-NoProfile', '-Command', `[void][xml](Get-Content -Raw -LiteralPath '${wsbPath.replace(/'/g, "''")}')`],
      { stdio: 'pipe', windowsHide: true }
    );
  }
});

test('sandbox-setup.ps1 never contains network calls, never launches Jackalope, and collects required facts', async () => {
  const script = await fs.readFile(setupPath, 'utf8');

  // Strict no-network guard (no URLs, no web cmdlets, no .NET HTTP/WebClient/Sockets, no curl/wget/BITS)
  const forbiddenNetworkPatterns = [
    /\bInvoke-WebRequest\b/i,
    /\bInvoke-RestMethod\b/i,
    /\biwr\b/i,
    /\birm\b/i,
    /\bStart-BitsTransfer\b/i,
    /\bWebClient\b/i,
    /\bHttpClient\b/i,
    /\bWebRequest\b/i,
    /\bSystem\.Net\.Sockets\b/i,
    /\bcurl(\.exe)?\b/i,
    /\bwget(\.exe)?\b/i,
    /\bwinget\b/i,
    /\bhttps?:\/\//i,
  ];
  for (const pattern of forbiddenNetworkPatterns) {
    assert.doesNotMatch(script, pattern, `sandbox-setup.ps1 must not contain network call matching ${pattern}`);
  }

  // Must never launch Jackalope
  assert.doesNotMatch(script, /Jackalope\.Desktop\.exe/i, 'sandbox-setup.ps1 must not launch Jackalope.Desktop.exe');

  // Extracts to path with spaces + parentheses and opens Explorer
  assert.ok(script.includes('Jackalope Test (v)'), 'Must extract to "Jackalope Test (v)"');
  assert.match(script, /Expand-Archive\s+-LiteralPath/i, 'Must extract with Expand-Archive -LiteralPath');
  assert.match(script, /Start-Process\s+-FilePath\s+'explorer\.exe'/i, 'Must open extracted folder in Explorer');

  // Writes environment.txt with required facts
  assert.ok(script.includes('environment.txt'), 'Must write environment.txt on Desktop');
  for (const tool of ['node', 'git', 'npm', 'claude', 'codex', 'agy', 'gh']) {
    assert.ok(script.includes(`'${tool}'`), `environment.txt must check PATH tool: ${tool}`);
  }
  assert.ok(script.includes('F3017226-FE2A-4295-8BDF-00C3A9A7E4C5'), 'Must check WebView2 runtime registry GUID');
  assert.ok(script.includes('UserChoice'), 'Must check default browser');
  assert.ok(script.includes('DelegationConsole'), 'Must check default terminal setting');
  assert.ok(script.includes('Win32_LogicalDisk'), 'Must check free disk space');
});

test('make-clean-machine-test.ps1 generates valid .wsb in temp dir', { skip: process.platform !== 'win32' }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-wsb-test-'));
  const fakeReleaseDir = path.join(tmpDir, 'Release & Test');
  const outWsb = path.join(tmpDir, 'jackalope-clean.wsb');
  try {
    await fs.mkdir(fakeReleaseDir, { recursive: true });
    await fs.writeFile(path.join(fakeReleaseDir, 'jackalope-v0.2.0-win-x64.zip'), 'dummy', 'utf8');

    execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        makeScriptPath,
        '-ReleaseDir',
        fakeReleaseDir,
        '-OutFile',
        outWsb,
      ],
      { stdio: 'pipe', windowsHide: true }
    );

    const generated = await fs.readFile(outWsb, 'utf8');
    assertWellFormedXml(generated);
    assert.ok(!generated.includes('__JACKALOPE_RELEASE_DIR__'));
    assert.ok(!generated.includes('__JACKALOPE_SCRIPTS_DIR__'));
    assert.ok(generated.includes('Release &amp; Test'), 'Must XML-escape special characters like & in host paths');

    // Parse with PowerShell [xml] to prove Windows Sandbox will accept it
    execFileSync(
      'pwsh',
      ['-NoProfile', '-Command', `[void][xml](Get-Content -Raw -LiteralPath '${outWsb.replace(/'/g, "''")}')`],
      { stdio: 'pipe', windowsHide: true }
    );
  } finally {
    await removeTemp(tmpDir);
  }
});

test('docs/CLEAN-MACHINE-TEST.md documents enablement, launch steps, 16-item checklist, and results table', async () => {
  const doc = await fs.readFile(docPath, 'utf8');
  assert.ok(doc.includes("Enable-WindowsOptionalFeature -Online -FeatureName 'Containers-DisposableClientVM' -All"));
  assert.ok(doc.includes('desktop\\make-clean-machine-test.ps1'));
  for (let i = 1; i <= 16; i += 1) {
    assert.match(doc, new RegExp(`^###\\s+${i}\\.`, 'm'), `Checklist must include item ${i}`);
  }
  const whatISawCount = (doc.match(/\*\*What I saw:\*\*/g) || []).length;
  assert.equal(whatISawCount, 16, 'Each of the 16 checklist items must have a "What I saw" block');
  assert.ok(doc.includes('Final Results Table'));
});
