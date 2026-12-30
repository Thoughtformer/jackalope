import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { museImageTui, patchTranscript, writeMuseTheme } from '../src/muse-images.mjs';
import { powershellTerminalBootstrap } from '../src/cli-shim.mjs';
import { removeTemp } from './remove-temp.mjs';

const transcript = `function FileChips(props) {
  return (
      {props.files.map((f) => {
        return (
          <box
            key={f.path}
            flexDirection="row"
            gap={1}
            onMouseDown={() => ctl.download(f.path, f.byte_len)}
          >
          </box>
        )
      })}
  )
}
`;

test('muse-cli pictures: a patched copy is made and the installed app stays as it was', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jk-muse-tui-'));
  t.after(() => removeTemp(dir));
  assert.equal(museImageTui({ localAppData: dir }), null);
  const app = join(dir, 'Programs', 'muse-cli', 'Lib', 'site-packages', 'muse_cli', 'tui');
  await mkdir(join(app, 'src', 'components'), { recursive: true });
  await writeFile(join(app, 'bun.lock'), 'lock');
  const file = join(app, 'src', 'components', 'Transcript.tsx');
  await writeFile(file, transcript);
  await writeFile(join(app, 'src', 'theme.ts'), 'export const theme = {\n  bg: "#000000",\n} as const\n');
  const copy = museImageTui({ localAppData: dir });
  assert.match(await readFile(join(copy, 'src', 'components', 'Transcript.tsx'), 'utf8'), /<InlineImage file=\{f\} \/>/);
  assert.equal(await readFile(file, 'utf8'), transcript);
  assert.equal(museImageTui({ localAppData: dir }), copy);
  assert.match(await readFile(join(copy, 'src', 'theme.ts'), 'utf8'), /muse-theme\.json/);
  writeMuseTheme({ bg: '#112233', text: 'red; bad' }, { localAppData: dir });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'Jackalope', 'muse-theme.json'), 'utf8')), { bg: '#112233' });
  assert.equal(patchTranscript('a different version'), null);
  assert.match(powershellTerminalBootstrap('shim', { museTuiDir: 'd' }), /OPENTUI_IMAGE_PROTOCOL='sixel'/);
  assert.match(powershellTerminalBootstrap('shim', { museTuiDir: "C:\\O'Brien" }), /\$env:MUSE_CLI_TUI_DIR='C:\\O''Brien'/);
});
