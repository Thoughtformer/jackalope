import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

try {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (!pkg?.name || pkg.type !== 'module') throw new Error('Invalid package.json module configuration');
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    throw new Error('Zero-runtime-dependency invariant violated in package.json');
  }

  const allocation = JSON.parse(readFileSync(new URL('./allocation-data.json', import.meta.url), 'utf8'));
  if (!allocation || typeof allocation !== 'object' || Object.keys(allocation).length === 0) {
    throw new Error('Invalid src/allocation-data.json');
  }

  const requiredFiles = [
    '../kit/VERSION',
    '../public/index.html',
    '../public/vendor/xterm.mjs',
    '../public/vendor/xterm-LICENSE.txt',
    '../public/vendor/addon-image.mjs',
    '../public/vendor/addon-image-LICENSE.txt',
    './server.mjs',
  ];
  for (const rel of requiredFiles) {
    if (!existsSync(new URL(rel, import.meta.url))) {
      throw new Error(`Missing required runtime file: ${rel}`);
    }
  }
  console.log('PASS  Core runtime integrity verified (zero npm deps, kit, vendored xterm, allocation data)');

  const researchDir = new URL('../research/', import.meta.url);
  if (existsSync(researchDir)) {
    const sources = [
      ['references/original-project-notes.txt', '3f1c5dc29a0a69d077e050ddd89d97cb71836f691f48951d6cd429a1eb1d6d07'],
      ['references/AI_Toolkit_Allocation_Map.pdf', 'f9d170c5282d84260dbfda4e8753460946cdac00cc60877cbcdda6810b4d0b30'],
    ];
    for (const [file, expected] of sources) {
      const data = readFileSync(new URL(`../research/${file}`, import.meta.url));
      const hash = createHash('sha256').update(data).digest('hex');
      if (hash !== expected) throw new Error(`${file} differs from the original source`);
      console.log(`PASS  ${file} matches the original source`);
    }
  }
} catch (error) {
  console.error(`FAIL  ${error.message}`);
  process.exitCode = 1;
}
