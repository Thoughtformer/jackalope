import { readFileSync } from 'node:fs';

const snapshot = JSON.parse(readFileSync(new URL('./allocation-data.json', import.meta.url), 'utf8'));

export function readAllocation() {
  return structuredClone(snapshot);
}
