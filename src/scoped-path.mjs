import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { isPrivateSegment } from './git-workspace.mjs';
import { windows, fault } from './workbench-common.mjs';

export function within(root, location) {
  const path = relative(root, location);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(windows ? '..\\' : '../');
}

export function fileSegment(segment) {
  const lower = segment.toLowerCase();
  return !/^(\.|\.\.)$/.test(segment) && !/[<>:"|?*\x00-\x1f]|[. ]$/.test(segment)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(segment)
    && !isPrivateSegment(lower) && !lower.startsWith('.env') && !lower.startsWith('.jackalope-');
}

export function scoped(root, requested = '', { create = false } = {}) {
  if (typeof requested !== 'string' || requested.length > 2048 || isAbsolute(requested) || /^[\\/]/.test(requested)) {
    throw fault(400, 'Use a workspace-relative path.');
  }
  const parts = requested.split(/[\\/]/).filter(Boolean);
  let path = root;
  let stat = lstatSync(root);
  for (const [index, part] of parts.entries()) {
    if (!fileSegment(part)) throw fault(403, 'This workspace path is protected.');
    path = join(path, part);
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (create && index === parts.length - 1) return { path, display: parts.join('/'), stat: null };
      throw fault(404, 'Workspace path does not exist.');
    }
    if (stat.isSymbolicLink() || !within(root, realpathSync(path)) || (stat.isFile() && stat.nlink > 1)) {
      throw fault(403, 'Linked workspace paths are protected.');
    }
    if (index < parts.length - 1 && !stat.isDirectory()) throw fault(404, 'Workspace folder does not exist.');
  }
  return { path, display: parts.join('/'), stat };
}
