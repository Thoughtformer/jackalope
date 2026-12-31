// muse-cli's full-screen app lists a picture as a download link. Jackalope keeps a copy of that app
// which also draws the picture, and points its terminals at the copy. The installed app is not changed.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

const COMPONENT = `function InlineImage({ file }: { file: FileRef }) {
  const { ctl } = useApp()
  const [source, setSource] = useState<string>()
  const [size, setSize] = useState({ width: 56, height: 18 })
  const picture = useRef<any>(null)
  useEffect(() => {
    let live = true
    // Opening a chat must not pull large files; those wait for the Download line.
    if (!(file.byte_len <= 10_000_000)) return
    // A preview goes to the cache, so Downloads only holds what was asked for.
    const dir = "~/.cache/muse-cli/previews/" + Bun.hash(file.path).toString(36)
    ctl.bridge.request("download", { path: file.path, byte_len: file.byte_len, dir }, 300_000)
      .then((res) => { const row = res.rows[0]; if (live && row?.file && !row.error) setSource(row.file) })
      .catch(() => {})
    return () => { live = false }
  }, [file.path])
  // A picture that cannot be read leaves no empty space.
  return source ? <image ref={picture} source={source} fit="fit" width={size.width} height={size.height}
    // The space shrinks to the picture's own shape, so none is left empty beside or below it.
    onLoad={(image) => setSize(picture.current.getFittedSize(56, 18, undefined, image.width, image.height))}
    onError={() => setSource(undefined)} /> : null
}

`;

const CHIP_START = `          <box
            key={f.path}
            flexDirection="row"
            gap={1}
            onMouseDown={() => ctl.download(f.path, f.byte_len)}
          >
`;
const CHIP_END = `          </box>
        )
      })}
`;

/** The app source with pictures drawn above their download line, or null when it is not the expected source. */
export function patchTranscript(source) {
  const text = source.replaceAll('\r\n', '\n');
  if (['function FileChips(', CHIP_START].some((anchor) => text.split(anchor).length !== 2)) return null;
  const start = text.indexOf(CHIP_START);
  const end = text.indexOf(CHIP_END, start);
  if (end < 0) return null;
  const chip = text.slice(start + CHIP_START.length, end);
  // A picture gets a framed section of its own, apart from the text. Other files look as before.
  return `${text.slice(0, start)}          <box key={f.path} flexDirection="column" alignSelf="flex-start"
            {...(kind === "image" ? { border: true, borderStyle: "rounded" as const, borderColor: theme.divider, paddingX: 1, marginBottom: 1 } : {})}>
          {kind === "image" ? <InlineImage file={f} /> : null}
          <box flexDirection="row" gap={1} onMouseDown={() => ctl.download(f.path, f.byte_len)}>
${chip}          </box>
          </box>
        )
      })}
${text.slice(end + CHIP_END.length)}`.replace('function FileChips(', () => `${COMPONENT}function FileChips(`);
}

const THEME_READER = `
// Jackalope writes the current theme's colors here, and they take the place of the ones above.
try {
  Object.assign(theme, JSON.parse(readFileSync(process.env.LOCALAPPDATA + "/Jackalope/muse-theme.json", "utf8")))
} catch {}
`;

/** The app's color table followed by a read of Jackalope's colors, or null when it is not the expected source. */
export function patchTheme(source) {
  const text = source.replaceAll('\r\n', '\n');
  const end = '} as const\n';
  return text.includes('export const theme = {') && text.includes(end)
    ? `import { readFileSync } from "node:fs"\n${text.replace(end, () => end + THEME_READER)}`
    : null;
}

/** Where the patched app looks for the theme's colors. Only hex colors are written. */
export function writeMuseTheme(colors, { localAppData = process.env.LOCALAPPDATA } = {}) {
  if (!localAppData) return { saved: false };
  const safe = Object.entries(colors ?? {}).filter(([name, value]) => /^[a-zA-Z]{2,20}$/.test(name) && /^#[0-9a-f]{6}$/i.test(value));
  mkdirSync(join(localAppData, 'Jackalope'), { recursive: true });
  writeFileSync(join(localAppData, 'Jackalope', 'muse-theme.json'), JSON.stringify(Object.fromEntries(safe.slice(0, 30))));
  return { saved: true };
}

/** The folder for MUSE_CLI_TUI_DIR, or null when muse-cli is not installed where Jackalope puts it. */
export function museImageTui({ localAppData = process.env.LOCALAPPDATA } = {}) {
  if (!localAppData) return null;
  const source = join(localAppData, 'Programs', 'muse-cli', 'Lib', 'site-packages', 'muse_cli', 'tui');
  try {
    const transcript = join('src', 'components', 'Transcript.tsx');
    const patched = patchTranscript(readFileSync(join(source, transcript), 'utf8'));
    const themeFile = join('src', 'theme.ts');
    const themed = patchTheme(readFileSync(join(source, themeFile), 'utf8'));
    if (!patched || !themed) return null;
    // Named by content, so a muse-cli update or a new patch gets its own copy.
    const hash = createHash('sha256').update(patched).update(themed).update(readFileSync(join(source, 'bun.lock'))).digest('hex').slice(0, 12);
    const target = join(localAppData, 'Jackalope', 'muse-tui', hash);
    if (!existsSync(target)) {
      const partial = `${target}.${process.pid}.tmp`;
      rmSync(partial, { recursive: true, force: true });
      cpSync(source, partial, { recursive: true, filter: (path) => !path.split(sep).includes('node_modules') });
      writeFileSync(join(partial, transcript), patched);
      writeFileSync(join(partial, themeFile), themed);
      renameSync(partial, target);
    }
    return target;
  } catch {
    return null;
  }
}
