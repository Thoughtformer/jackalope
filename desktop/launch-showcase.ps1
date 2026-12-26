[CmdletBinding()]
param(
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'Jackalope\showcase'),
  [string]$ShowcaseProject = 'C:\Projects\jackalope-demo',
  [switch]$ResetShowcase
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot

function Find-NodeExe {
  $bundled = Join-Path $repoRoot 'runtime\node\node.exe'
  if (Test-Path $bundled) { return $bundled }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

$nodeExe = Find-NodeExe
if ($nodeExe) {
  $probeScript = @"
import { loadAgentCatalog, probeAgentSignInStatus } from './src/onboard.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const { entries: catalog = [] } = await loadAgentCatalog();
const targets = ['claude-code', 'codex', 'agy'];
for (const id of targets) {
  const entry = catalog.find((item) => item.id === id || item.binary === id);
  if (!entry) continue;
  let binaryPath = null;
  try {
    const { stdout } = await execFileAsync('where.exe', [entry.binary], { windowsHide: true, timeout: 4000 });
    binaryPath = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
  } catch {}
  if (!binaryPath) {
    console.log((entry.label || entry.name || entry.id) + ': not signed in');
    continue;
  }
  const probe = await probeAgentSignInStatus(entry, { binaryPath }, {}).catch(() => ({ signInState: 'needs_signin' }));
  console.log((entry.label || entry.name || entry.id) + ': ' + (probe.signInState === 'signed_in' ? 'signed in' : 'not signed in'));
}
"@
  Push-Location $repoRoot
  try {
    & $nodeExe --input-type=module -e $probeScript
  } finally {
    Pop-Location
  }
} else {
  Write-Output 'Claude Code: not signed in'
  Write-Output 'Codex: not signed in'
  Write-Output 'Antigravity: not signed in'
}

Write-Output "Showcase data dir: $DataDir"
Write-Output 'Note: sign in to the free web chats (Claude, ChatGPT, Gemini, Grok) once; sessions persist inside the showcase data dir.'

$exeCandidates = @(
  (Join-Path $repoRoot 'Jackalope.Desktop.exe'),
  (Join-Path $repoRoot 'output\desktop\Jackalope.Desktop.exe')
)
$exe = $exeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) {
  throw 'Jackalope.Desktop.exe was not found. Build it first with: pwsh -NoProfile -File desktop\build.ps1'
}

# Start-Process joins the array with spaces, so paths must carry their own quotes.
$launchArgs = @('--showcase', '--data-dir', ('"' + $DataDir + '"'), '--showcase-project', ('"' + $ShowcaseProject + '"'))
if ($ResetShowcase) { $launchArgs += '--reset-showcase' }

Start-Process -FilePath $exe -ArgumentList $launchArgs -WorkingDirectory $repoRoot
