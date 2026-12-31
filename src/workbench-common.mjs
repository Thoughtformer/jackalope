import { execFile } from 'node:child_process';
import 'node:path';
import { promisify } from 'node:util';

export const execute = promisify(execFile);

export const windows = process.platform === 'win32';

export const TERMINAL_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);

/**
 * Validate and normalize a workbench pane layout tree.
 * Shared by workbench state/starter loading and scripts/export-layout.mjs.
 */

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const fileLimit = 1024 * 1024;
// Attachments such as pictures and sounds. Sent as base64, so this must stay under the request limit.
export const uploadLimit = 5 * 1024 * 1024;

export const outputLimit = 320000;

export function fault(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}
