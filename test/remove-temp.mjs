import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';

// Windows can hold a folder while a test's child process exits. A failed cleanup must not
// replace the test's own result, so these warn instead of throwing.
const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
const warn = (path, error) => console.warn(`left behind ${path}: ${error.code}`);

export function removeTempSync(path) {
  try { rmSync(path, options); } catch (error) { warn(path, error); }
}

export async function removeTemp(path) {
  await rm(path, options).catch((error) => warn(path, error));
}
