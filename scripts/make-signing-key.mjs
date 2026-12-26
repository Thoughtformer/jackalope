import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const backupPath = join(homedir(), 'jackalope-update-signing.key');
const publicPath = fileURLToPath(new URL('../src/update-public-key.mjs', import.meta.url));
const backup = await open(backupPath, 'wx', 0o600);
try {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  await backup.writeFile(privatePem);
  await backup.sync();
  const result = spawnSync('gh', ['secret', 'set', 'UPDATE_SIGNING_KEY', '--repo', 'Thoughtformer/jackalope'], { input: privatePem, stdio: ['pipe', 'ignore', 'pipe'], encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error('Could not set the GitHub secret. The private key backup was retained.');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  await writeFile(publicPath, `export const UPDATE_PUBLIC_KEY = ${JSON.stringify(publicPem)};\n`);
  console.log(`Update public key configured. Private key backup: ${backupPath}`);
} finally {
  await backup.close();
}
