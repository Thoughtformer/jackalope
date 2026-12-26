import assert from 'node:assert/strict';
import test from 'node:test';
import { assertThemeFile } from '../src/theme-file.mjs';

const ok = (ext, text) => assert.doesNotThrow(() => assertThemeFile(ext, text), `${ext}: ${text.slice(0, 40)}`);
const bad = (ext, text) => assert.throws(() => assertThemeFile(ext, text), { statusCode: 400 }, `${ext}: ${text.slice(0, 40)}`);

test('real theme exports and palettes are accepted', () => {
  ok('.json', JSON.stringify({ name: 'Mine', colors: { well: '#112233', text: '#ffffff' }, logo: { chroma: 3, glow: true } }));
  ok('.json', JSON.stringify(['#112233', '#abc']));
  ok('.json', JSON.stringify({ colors: ['#112233', '#445566'] }));
  ok('.gpl', 'GIMP Palette\nName: x\n0 0 0 Black\n');
  ok('.hex', '112233\n445566\n');
  ok('.txt', '#112233, #445566');
  ok('.json', '\uFEFF' + JSON.stringify({ name: 'Bom', colors: { a: '#fff' } }));
});

test('credential files, configs and arbitrary text or json are refused whatever they are named', () => {
  bad('.json', JSON.stringify({ apiKey: 'sk-secret', token: 'abc' }));
  bad('.json', JSON.stringify({ name: 'x', colors: { a: '#fff' }, token: 'abc' }));
  bad('.json', JSON.stringify({ name: 'x', colors: { a: { nested: 'object' } } }));
  bad('.json', JSON.stringify({ name: 'x', colors: { a: 'x'.repeat(500) } }));
  bad('.json', '{"name":"x"}');
  bad('.json', 'not json at all');
  bad('.json', JSON.stringify([{ secret: 1 }]));
  bad('.txt', 'password=hunter2\nsecond line');
  bad('.txt', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----');
  bad('.hex', '');
  bad('.gpl', '[core]\nrepositoryformatversion = 0');
  bad('.exe', '#112233');
});
