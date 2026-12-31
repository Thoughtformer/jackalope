import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { windows } from './workbench-common.mjs';

export const RM_HOLDERS_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RmLock {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint pSessionHandle);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames, uint nApplications, RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo, [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);
  public static string Holders(string path) {
    uint handle; string key = Guid.NewGuid().ToString();
    if (RmStartSession(out handle, 0, key) != 0) return "";
    try {
      if (RmRegisterResources(handle, 1, new string[]{ path }, 0, null, 0, null) != 0) return "";
      uint needed = 0, count = 0, reboot = 0;
      int res = RmGetList(handle, out needed, ref count, null, ref reboot);
      if (needed == 0) return "";
      count = needed; var info = new RM_PROCESS_INFO[count];
      res = RmGetList(handle, out needed, ref count, info, ref reboot);
      if (res != 0) return "";
      var pids = new int[count];
      for (int i = 0; i < count; i++) pids[i] = info[i].Process.dwProcessId;
      return string.Join(",", pids);
    } finally { RmEndSession(handle); }
  }
}
"@
[RmLock]::Holders($env:JACKALOPE_LOCK_PATH)
`;

export function windowsPowerShell() {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function probe(args, options) {
  return new Promise((resolve, reject) => {
    const child = execFile(windowsPowerShell(), args, options, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.unref();
    child.stdin?.end();
    child.stdout?.unref();
    child.stderr?.unref();
  });
}

export async function listRestartManagerHolders(lockPath, signal = AbortSignal.timeout(15000)) {
  const out = await probe(['-NoProfile', '-NonInteractive', '-Command', RM_HOLDERS_SCRIPT], {
    encoding: 'utf8', signal, windowsHide: true, maxBuffer: 1024 * 1024,
    env: { ...process.env, JACKALOPE_LOCK_PATH: lockPath },
  });
  return String(out).trim().split(',').map((part) => Number(part.trim())).filter((pid) => Number.isSafeInteger(pid) && pid > 0);
}

export async function listProcessParents(signal = AbortSignal.timeout(15000)) {
  const table = await probe(
    ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
    { encoding: 'utf8', signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  return new Map(table.split(/\r?\n/).map((line) => line.trim().split(/\s+/).map(Number)).filter((pair) => pair.length === 2));
}

export function pidInTree(pid, rootPid, parents) {
  const seen = new Set();
  for (let current = pid; Number.isSafeInteger(current) && current > 0 && !seen.has(current) && seen.size < 64; current = parents.get(current)) {
    if (current === rootPid) return true;
    seen.add(current);
  }
  return false;
}

export function ownershipScan(signal = AbortSignal.timeout(15000)) {
  let table;
  return { signal, parents: () => table ??= listProcessParents(signal) };
}

export function scanSession(session, run) {
  if (session.scan) return session.scan.result;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
  const scan = ownershipScan(signal);
  const result = run(scan).finally(() => { session.scan = null; });
  session.scan = { controller, result };
  return result;
}

export async function verifyCodexLockOwner({ shellPid, lockPath, scan = ownershipScan() } = {}) {
  if (!windows || !Number.isSafeInteger(shellPid) || shellPid <= 0) return false;
  if (typeof lockPath !== 'string' || !lockPath || !existsSync(lockPath)) return false;
  try {
    const holders = await listRestartManagerHolders(lockPath, scan.signal);
    if (!holders.length) return false;
    const parents = await scan.parents();
    return holders.some((pid) => pidInTree(pid, shellPid, parents));
  } catch {
    scan.failed = true;
    return false;
  }
}
