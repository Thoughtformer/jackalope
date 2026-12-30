import { launch, resolveProviderCommand } from './providers.mjs';

let known;

/** The name of the person's muse.ai agent, or null when muse-cli cannot say. */
export async function readMuseName() {
  if (known) return known;
  const resolved = resolveProviderCommand('muse-cli');
  if (!resolved.command) return null;
  const result = await launch(resolved.command, [...resolved.prefixArgs, 'status'], { timeout: 30000 });
  if (result.code !== 0) return null;
  try {
    const name = JSON.parse(result.stdout).identity?.name;
    if (typeof name === 'string' && name.trim()) known = name.trim().slice(0, 40);
  } catch {}
  return known ?? null;
}
