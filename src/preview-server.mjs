import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileLimit, fault } from './workbench-common.mjs';
import { fileSegment, scoped } from './scoped-path.mjs';
import { sessionLog, recordOutput } from './terminal-backends.mjs';

export const previewTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json'], ['.txt', 'text/plain; charset=utf-8'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
]);

export const previewPolicy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'";

export const reloadScript = `<script src="/__jackalope_preview_reload.js" crossorigin="anonymous"></script>`;

// The app-owned loopback server retains the stable browser origin while this
// process is replaced when a trusted Node module changes.
export const nodeWorker = `
  const target = process.argv[1];
  const errorText = (error) => error instanceof Error ? error.message : String(error);
  const handler = import(target).then(({ default: fn }) => {
    if (typeof fn !== 'function') throw Error('Export a default function that returns a Response.');
    return fn;
  }).catch((error) => { console.error(errorText(error)); return null; });
  process.on('message', async ({ id, url, method }) => {
    try {
      const fn = await handler;
      if (!fn) throw Error('Node preview module could not be loaded. Check its logs.');
      const result = await fn(new Request(url, { method }));
      if (!(result instanceof Response)) throw Error('Node preview module must return a Response.');
      let length = 0;
      const chunks = [];
      if (result.body && method !== 'HEAD') {
        for await (const chunk of result.body) {
          length += chunk.byteLength;
          if (length > 1048576) throw Error('Node preview response exceeds 1 MiB.');
          chunks.push(chunk);
        }
      }
      process.send({ id, status: result.status, type: result.headers.get('content-type'), body: Buffer.concat(chunks).toString('base64') });
    } catch (error) {
      const message = errorText(error);
      console.error(message);
      process.send({ id, error: message });
    }
  });
`;

export function deployNodePreview(path, directory, log) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'LANG'].includes(key.toUpperCase())));
  const child = spawn(process.execPath, [
    '--permission', `--allow-fs-read=${directory}/*`, '--input-type=module', '--eval', nodeWorker, pathToFileURL(path).href,
  ], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  recordOutput(child, log);
  const pending = new Map();
  child.on('message', ({ id, ...result }) => pending.get(id)?.finish(result));
  const closed = new Promise((resolveClose) => child.once('close', () => {
    for (const item of pending.values()) item.finish({ error: 'Node preview process ended.' });
    resolveClose();
  }));
  return {
    request(url, method) {
      return new Promise((resolveRequest) => {
        const id = randomUUID();
        const finish = (result) => {
          clearTimeout(timeout);
          pending.delete(id);
          resolveRequest(result);
        };
        const timeout = setTimeout(() => finish({ error: 'Node preview request timed out.' }), 5000);
        pending.set(id, { finish });
        child.send({ id, url, method }, (error) => {
          if (error) finish({ error: error.message });
        });
      });
    },
    async close() {
      child.kill();
      await closed;
    },
  };
}

export async function createPreview(path, directory, mode, entry) {
  const viewers = new Set();
  const log = sessionLog();
  let worker = mode === 'node' ? deployNodePreview(path, directory, log) : null;
  let refreshTimer;
  let closing = false;
  let reload = Promise.resolve();

  function refresh() {
    if (closing) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      reload = reload.then(async () => {
        if (worker) {
          await worker.close();
          if (closing) return;
          worker = deployNodePreview(path, directory, log);
        }
        for (const response of viewers) {
          if (response.writableLength > 32768) response.end();
          else response.write('data: reload\n\n');
        }
      }).catch((error) => log.append(`\n${error.message}\n`));
    }, 160);
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const host = `127.0.0.1:${server.address().port}`;
      if (request.headers.host !== host || !['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(403).end();
        return;
      }
      const url = new URL(request.url, `http://${host}`);
      if (url.origin !== `http://${host}`) throw fault(403, 'Use this preview origin.');
      const name = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (name === '__jackalope_preview_updates') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': 'null' });
        viewers.add(response);
        response.write(': connected\n\n');
        response.once('close', () => viewers.delete(response));
        return;
      }
      if (name === '__jackalope_preview_reload.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': 'null' });
        response.end("const updates = new EventSource('/__jackalope_preview_updates'); updates.onmessage = () => location.reload();");
        return;
      }
      response.setHeader('Content-Security-Policy', `${previewPolicy}; connect-src 'self' ${url.origin}`);
      let content, type, status = 200;
      let asset;
      if (name) {
        try {
          asset = scoped(directory, name);
        } catch (error) {
          if (error.statusCode !== 404 || !worker) throw error;
        }
      }
      // Node modules are served through their handler. Static files in the
      // same folder (for example a stylesheet) keep their ordinary URLs.
      if (worker && (!asset?.stat?.isFile() || !previewTypes.has(extname(name).toLowerCase()) || asset.path === path)) {
        const result = await worker.request(url.href, request.method);
        if (result.error) throw fault(502, result.error);
        ({ type, status } = result);
        content = Buffer.from(result.body, 'base64');
      } else {
        const file = scoped(directory, name || entry, { create: false });
        const { size } = file.stat;
        type = previewTypes.get(extname(file.path).toLowerCase());
        if (!type || !file.stat.isFile()) throw fault(404, 'This preview file type is unavailable.');
        if (size > fileLimit) throw fault(413, 'Preview files are limited to 1 MiB.');
        content = await readFile(file.path);
      }
      if (/^text\/html\b/i.test(type ?? '')) {
        const html = content.toString('utf8');
        content = html.includes('</body>') ? html.replace('</body>', `${reloadScript}</body>`) : html + reloadScript;
      }
      response.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch (error) {
      const status = error.statusCode ?? (error instanceof URIError ? 400 : 500);
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(status === 500 ? 'Preview request failed.' : error.message);
    }
  });
  let watcher;
  try {
    watcher = watch(directory, { recursive: true }, (_event, filename) => {
      if (filename && !String(filename).split(/[\\/]/).every(fileSegment)) return;
      refresh();
    });
    watcher.on('error', (error) => log.append(`\nLive reload: ${error.message}\n`));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    watcher?.close();
    await worker?.close();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    log,
    async stop() {
      if (closing) return;
      closing = true;
      clearTimeout(refreshTimer);
      watcher.close();
      for (const response of viewers) response.end();
      const closed = new Promise((resolveClose) => server.close(resolveClose));
      server.closeAllConnections();
      await reload;
      await worker?.close();
      await closed;
    },
  };
}
