import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { UPDATE_PUBLIC_KEY } from '../src/update-public-key.mjs';

const sums = process.argv[2] ?? 'output/release/SHA256SUMS.txt';
const signature = process.argv[3] ?? 'output/release/SHA256SUMS.sig';
if (!UPDATE_PUBLIC_KEY.trim()) {
  await rm(signature, { force: true });
  console.warn('Update signing is disabled: no public key is configured.');
} else {
  const pem = process.env.UPDATE_SIGNING_KEY;
  if (!pem) throw new Error('UPDATE_SIGNING_KEY is required when an update public key is configured.');
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(UPDATE_PUBLIC_KEY);
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519' ||
      !createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).equals(publicKey.export({ type: 'spki', format: 'der' }))) {
    throw new Error('UPDATE_SIGNING_KEY does not match the configured Ed25519 public key.');
  }
  await writeFile(signature, `${sign(null, await readFile(sums), privateKey).toString('base64')}\n`);
}
