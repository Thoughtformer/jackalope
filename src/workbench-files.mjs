import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { GIT_MISSING_MESSAGE, getGitCapability, git, gitAsync, hasOwnRepositoryAsync, initVersionHistory, isPrivateSegment, requireGitAvailable } from './git-workspace.mjs';
import { scanSecrets } from './guards.mjs';
import { resolveAgentHandbookPath, userDataDir } from './version.mjs';
import { windows, fileLimit, uploadLimit, fault } from './workbench-common.mjs';
import { within, fileSegment, scoped } from './scoped-path.mjs';
import { sanitizedEnv } from './terminal-backends.mjs';
import { opensDirectly, sentFilePath } from './sent-files.mjs';

export function createFileActions(context) {
  const { rangeRoot, workspace, getJobs, stateDirectory, firstSeen, changeRoot, writeWorkspaceFile, resolveTerminalFilePath, validateExternalUrl } = context;
  return {
    'tool.changes': async ({ rangeId } = {}) => {
      const projectRoot = rangeRoot(rangeId);
      if (!getGitCapability().available) {
        return { repository: false, changes: [], gitAvailable: false, gitError: GIT_MISSING_MESSAGE };
      }
      try {
        if (!await hasOwnRepositoryAsync(projectRoot, { requireGit: true })) return { repository: false, changes: [], gitAvailable: true };
      } catch (error) {
        return { repository: false, changes: [], gitAvailable: error.code !== 'git-missing', gitError: error.message };
      }
      const changes = [];
      const observed = new Set();
      const jobs = projectRoot === workspace ? getJobs().filter((job) => job.status === 'running') : [];
      const roots = [{ root: projectRoot, job: null }];
      for (const job of jobs) {
        if (!job.worktree?.path) continue;
        const absolute = resolve(job.worktree.path);
        if (within(join(stateDirectory, 'worktrees'), absolute) && existsSync(absolute)) roots.push({ root: absolute, job });
      }
      for (const source of roots) {
        const result = await gitAsync(source.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
        if (result.status !== 0) throw fault(409, 'Could not read version history changes.');
        const rows = result.stdout.split('\0').filter(Boolean);
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index];
          const status = row.slice(0, 2);
          const path = row.slice(3).replaceAll('\\', '/');
          if (/^[RC]|^.[RC]/.test(status)) index += 1;
          if (path.split('/').some((part) => isPrivateSegment(part)) ||
              path === '.agent/archive' || path.startsWith('.agent/archive/')) continue;
          try { scoped(source.root, path, { create: true }); } catch { continue; }
          const key = `${projectRoot}\0${source.job?.id ?? 'workspace'}:${path}`;
          observed.add(key);
          if (!firstSeen.has(key)) firstSeen.set(key, Date.now());
          const owner = source.job ?? jobs.find((job) => !job.worktree && job.cwd && job.cwd !== '.' &&
            (path === job.cwd || path.startsWith(job.cwd.replaceAll('\\', '/') + '/')));
          changes.push({ status, path, firstSeen: firstSeen.get(key), owner: owner?.owner || 'manual or unattributed', jobId: source.job?.id ?? null });
        }
      }
      for (const key of firstSeen.keys()) if (key.startsWith(projectRoot + '\0') && !observed.has(key)) firstSeen.delete(key);
      changes.sort((a, b) => b.firstSeen - a.firstSeen);
      return { repository: true, changes, gitAvailable: true };
    },
    'tool.diff': ({ path, jobId, rangeId }) => {
      requireGitAvailable();
      const root = changeRoot(rangeId, jobId);
      const file = scoped(root, path, { create: true });
      if (file.stat && !file.stat.isFile()) throw fault(400, 'Choose a file.');
      const result = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--', file.display]);
      if (result.status !== 0) throw fault(409, 'Could not read the file diff.');
      return { path: file.display, text: result.stdout.slice(0, 200 * 1024), truncated: result.stdout.length > 200 * 1024 };
    },
    'tool.initVersionHistory': ({ rangeId }) => initVersionHistory(rangeRoot(rangeId)),
    'tool.files': ({ path = '', rangeId }) => {
      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose a workspace folder.');
      const entries = readdirSync(folder.path, { withFileTypes: true })
        .filter((entry) => fileSegment(entry.name) && (entry.isDirectory() || entry.isFile()))
        .map((entry) => ({ name: entry.name, path: [folder.display, entry.name].filter(Boolean).join('/'), kind: entry.isDirectory() ? 'directory' : 'file' }))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      return { path: folder.display, workspace: rangeRoot(rangeId), entries };
    },
    'tool.findFiles': ({ query = '', rangeId }) => {
      const needle = String(query).trim().toLowerCase();
      if (!needle) return { matches: [] };
      const rootDir = rangeRoot(rangeId);
      const matches = [];
      const queue = [''];
      let visited = 0;
      while (queue.length && matches.length < 200 && visited < 10000) {
        const rel = queue.shift();
        const dir = rel ? join(rootDir, rel) : rootDir;
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          if (++visited > 10000) break;
          if (!fileSegment(entry.name) || entry.name === 'node_modules') continue;
          if (!entry.isDirectory() && !entry.isFile()) continue;
          const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
          if (entryRel.toLowerCase().includes(needle)) {
            matches.push({ name: entry.name, path: entryRel, kind: entry.isDirectory() ? 'directory' : 'file' });
            if (matches.length >= 200) break;
          }
          if (entry.isDirectory()) queue.push(entryRel);
        }
      }
      return { matches };
    },
    'tool.read': async ({ path, rangeId, jobId }) => {
      const file = scoped(changeRoot(rangeId, jobId), path);
      if (!file.stat.isFile()) throw fault(400, 'Choose a workspace file.');
      if (file.stat.size > fileLimit) throw fault(413, 'File editing is limited to 1 MiB.');
      const data = await readFile(file.path);
      if (data.includes(0)) throw fault(415, 'This file contains binary data.');
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch {
        throw fault(415, 'The editor supports UTF-8 text.');
      }
      return { path: file.display, text };
    },
    'tool.write': ({ path, text, rangeId, jobId }) => {
      if (typeof text !== 'string' || typeof path !== 'string' || !path) throw fault(400, 'Provide a file path and text.');
      const bytes = Buffer.from(text);
      if (bytes.length > fileLimit) throw fault(413, 'File editing is limited to 1 MiB.');
      return writeWorkspaceFile(changeRoot(rangeId, jobId), path, bytes, true);
    },
    'tool.upload': ({ name, path = '', data, rangeId }) => {
      if (typeof name !== 'string' || !name || name !== basename(name) || /[\\/]/.test(name) || !fileSegment(name)) {
        throw fault(400, 'Choose a valid upload filename.');
      }
      if (typeof data !== 'string' || data.length > Math.ceil(uploadLimit / 3) * 4) throw fault(413, 'Uploads are limited to 5 MiB.');
      const bytes = Buffer.from(data, 'base64');
      if (bytes.toString('base64') !== data) throw fault(400, 'Invalid base64 upload data.');
      if (bytes.length > uploadLimit) throw fault(413, 'Uploads are limited to 5 MiB.');
      const folder = scoped(rangeRoot(rangeId), path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose an upload folder.');
      return writeWorkspaceFile(rangeRoot(rangeId), [folder.display, name].filter(Boolean).join('/'), bytes);
    },
    'tool.resolveTerminalFile': ({ path = '', rangeId }) => {
      const resolved = resolveTerminalFilePath(rangeRoot(rangeId), path, { allowOutside: false });
      return { display: resolved.display, fullPath: resolved.fullPath };
    },
    'tool.openExternal': async ({ url }) => {
      const href = validateExternalUrl(url);
      let bin, args;
      if (windows) {
        bin = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
        args = ['url.dll,FileProtocolHandler', href];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = [href];
      } else {
        bin = 'xdg-open';
        args = [href];
      }
      // Explorer must be visible, and takes its own quoting for paths with spaces.
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: !windows, windowsVerbatimArguments: windows });
      await once(child, 'spawn');
      child.unref();
      return { url: href, opened: true };
    },
    /** Opens a document named in a terminal, or shows it in its folder. `sent` is a file an agent sent from its own computer. */
    'tool.openDocument': async ({ path = '', rangeId, sent = false, agent = '', folder = false, allowOutside = false, dryRun = false }) => {
      const fullPath = sent ? await sentFilePath(path, agent) : resolveTerminalFilePath(rangeRoot(rangeId), path, { allowOutside }).fullPath;
      const direct = !folder && opensDirectly(fullPath);
      if (dryRun) return { fullPath, opened: false, direct };
      const [bin, args] = windows ? ['explorer.exe', [direct ? `"${fullPath}"` : `/select,"${fullPath}"`]]
        : process.platform === 'darwin' ? ['open', direct ? [fullPath] : ['-R', fullPath]]
          : ['xdg-open', [direct ? fullPath : dirname(fullPath)]];
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: !windows, windowsVerbatimArguments: windows });
      await once(child, 'spawn');
      child.unref();
      return { fullPath, opened: true, direct };
    },
    'tool.openChatGptApp': async () => {
      if (!windows) throw fault(501, 'Open the ChatGPT app yourself on this system.');
      const child = spawn('explorer.exe', ['shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App'], { detached: true, stdio: 'ignore', env: sanitizedEnv() });
      await once(child, 'spawn');
      child.unref();
      return { opened: true };
    },
    'tool.openExplorer': async ({ path = '', rangeId, jobId, select = false, native = false, fromTerminal = false, allowOutside = false }) => {
      const baseRoot = jobId ? changeRoot(rangeId, jobId) : rangeRoot(rangeId);
      let targetPath, display, isDir, outsideTarget = false;
      if (fromTerminal) {
        select = true;
        const resolved = resolveTerminalFilePath(baseRoot, path, { allowOutside });
        targetPath = resolved.fullPath;
        display = resolved.display;
        isDir = resolved.isDir;
        outsideTarget = resolved.outside;
      } else {
        try {
          const file = scoped(baseRoot, path);
          targetPath = file.path;
          display = file.display;
          isDir = file.stat.isDirectory();
        } catch (err) {
          if (err.statusCode === 404 && path) {
            const parentRel = path.split('/').slice(0, -1).join('/');
            const parent = scoped(baseRoot, parentRel);
            targetPath = parent.path;
            display = parent.display;
            isDir = true;
            select = false;
          } else throw err;
        }
      }
      const useSelect = Boolean(select || !isDir);
      if (windows && native && !outsideTarget) return { path: display, fullPath: targetPath, select: useSelect, opened: true };
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = [useSelect ? `/select,"${targetPath}"` : `"${targetPath}"`];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = useSelect ? ['-R', targetPath] : [targetPath];
      } else {
        bin = 'xdg-open';
        args = [isDir ? targetPath : dirname(targetPath)];
      }
      // Explorer must be visible, and takes its own quoting for paths with spaces.
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: !windows, windowsVerbatimArguments: windows });
      await once(child, 'spawn');
      child.unref();
      return { path: display, opened: true };
    },
    'tool.openHandbookFolder': async () => {
      const handbookPath = resolveAgentHandbookPath();
      const folderDir = dirname(handbookPath);
      const hasFile = existsSync(handbookPath);
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = [hasFile ? `/select,"${handbookPath}"` : `"${folderDir}"`];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = hasFile ? ['-R', handbookPath] : [folderDir];
      } else {
        bin = 'xdg-open';
        args = [folderDir];
      }
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return { ok: true, path: handbookPath, folder: folderDir };
    },
    'tool.openLogFolder': async ({ filePath = '' } = {}) => {
      const logDir = join(userDataDir(), 'logs');
      mkdirSync(logDir, { recursive: true });
      let selectFile = null;
      if (typeof filePath === 'string' && filePath.trim()) {
        const candidate = resolve(filePath.trim());
        const rel = relative(logDir, candidate);
        if (!isAbsolute(rel) && !rel.startsWith('..') && existsSync(candidate)) {
          selectFile = candidate;
        }
      }
      let bin, args;
      if (windows) {
        bin = 'explorer.exe';
        args = [selectFile ? `/select,"${selectFile}"` : `"${logDir}"`];
      } else if (process.platform === 'darwin') {
        bin = 'open';
        args = selectFile ? ['-R', selectFile] : [logDir];
      } else {
        bin = 'xdg-open';
        args = [logDir];
      }
      // Explorer must be visible, and takes its own quoting for paths with spaces.
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', env: sanitizedEnv(), windowsHide: !windows, windowsVerbatimArguments: windows });
      await once(child, 'spawn');
      child.unref();
      return { path: selectFile || logDir, opened: true };
    },
    'tool.copyFile': async ({ path = '', rangeId, jobId }) => {
      if (!windows) throw fault(501, 'File clipboard copy is available on Windows.');
      if (typeof path !== 'string' || !path) throw fault(400, 'Choose a file or folder to copy.');
      const baseRoot = jobId ? changeRoot(rangeId, jobId) : rangeRoot(rangeId);
      const file = scoped(baseRoot, path);
      await new Promise((resolveCopy, rejectCopy) => {
        const proc = spawn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
          '-Command', 'Set-Clipboard -LiteralPath $env:JACKALOPE_COPY_PATH',
        ], {
          stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
          env: sanitizedEnv({ JACKALOPE_COPY_PATH: file.path }),
        });
        let err = '';
        proc.stderr.on('data', (d) => { err += d.toString(); });
        proc.once('error', rejectCopy);
        proc.once('close', (code) => code === 0 ? resolveCopy() : rejectCopy(fault(500, err.trim() || 'Could not copy file to clipboard.')));
      });
      return { path: file.display, copied: true };
    },
    'tool.scanText': ({ text }) => {
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 256 * 1024) {
        throw fault(400, 'Text to scan must be a string up to 256 KiB.');
      }
      const hits = scanSecrets(text);
      return { kinds: [...new Set(hits.map((hit) => hit.kind))], count: hits.length };
    },
    'tool.pasteFiles': async ({ path = '', rangeId }) => {
      if (!windows) return { paths: [] };
      const baseRoot = rangeRoot(rangeId);
      const folder = scoped(baseRoot, path);
      if (!folder.stat.isDirectory()) throw fault(400, 'Choose an upload folder.');
      const rawPaths = await new Promise((resolvePaste, rejectPaste) => {
        const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const proc = spawn(existsSync(exe) ? exe : 'powershell.exe', [
          '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
          '-Command', '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $files = Get-Clipboard -Format FileDropList -ErrorAction SilentlyContinue; if ($files) { $files | ForEach-Object { $_.FullName } }',
        ], {
          stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
          env: sanitizedEnv(),
        });
        let out = '';
        let err = '';
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (d) => { out += d; });
        proc.stderr.on('data', (d) => { err += d.toString(); });
        proc.once('error', rejectPaste);
        proc.once('close', (code) => code === 0 ? resolvePaste(out) : rejectPaste(fault(500, err.trim() || 'Could not read clipboard files.')));
      });
      const items = rawPaths.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 20);
      const pasted = [];
      for (const sourcePath of items) {
        let stat;
        try { stat = lstatSync(sourcePath); } catch { continue; }
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const abs = resolve(sourcePath);
        let inRangeRel = null;
        if (within(baseRoot, abs)) inRangeRel = relative(baseRoot, abs).replaceAll('\\', '/');
        else if (abs.toLowerCase().startsWith(baseRoot.toLowerCase() + '\\')) inRangeRel = abs.slice(baseRoot.length + 1).replaceAll('\\', '/');
        if (inRangeRel !== null) {
          try {
            const existing = scoped(baseRoot, inRangeRel);
            if (existing.stat.isFile()) { pasted.push(existing.display); continue; }
          } catch {}
        }
        if (stat.size > uploadLimit) throw fault(413, 'Uploads are limited to 5 MiB.');
        const baseName = basename(abs);
        if (!baseName || !fileSegment(baseName)) throw fault(400, 'Choose a valid upload filename.');
        const bytes = await readFile(abs);
        const dot = baseName.lastIndexOf('.');
        const hasExt = dot > 0 && dot < baseName.length - 1;
        const stem = hasExt ? baseName.slice(0, dot) : baseName;
        const ext = hasExt ? baseName.slice(dot) : '';
        let saved = null;
        for (let attempt = 0; attempt <= 50; attempt += 1) {
          const name = attempt === 0 ? baseName : `${stem} (${attempt})${ext}`;
          try {
            saved = await writeWorkspaceFile(baseRoot, [folder.display, name].filter(Boolean).join('/'), bytes);
            break;
          } catch (err) {
            if (err.statusCode !== 409 || attempt === 50) throw err;
          }
        }
        if (saved) pasted.push(saved.path);
      }
      return { paths: pasted };
    },
  };
}
