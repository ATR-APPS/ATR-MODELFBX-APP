import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const FOLDER = /^[a-z]:\\[^"<>|?*:`$%\x00-\x1f]+$/i;

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new Error('Too large');
  }
  return JSON.parse(body);
}

// Development only: lets the page opened on this computer start the Photo-to-3D server.
export function photo3dLauncher() {
  return {
    name: 'photo3d-launcher',
    apply: 'serve',
    config: () => ({
      define: { 'import.meta.env.PHOTO3D_FOLDER': JSON.stringify(path.resolve(import.meta.dirname, 'server')) },
    }),
    configureServer(server) {
      server.middlewares.use('/__photo3d/start', async (req, res) => {
        const reply = (status, error) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(error ? { error } : { ok: true }));
        };

        // Only this page, opened on this computer: never other websites or devices on the network
        const { host = '', origin } = req.headers;
        if (req.method !== 'POST' || !LOCAL_HOST.test(host) || origin !== `http://${host}`) return reply(403, 'forbidden');
        if (process.platform !== 'win32') return reply(501, 'platform');

        let folder;
        let port;
        try {
          ({ folder, port } = await readJson(req));
        } catch {
          return reply(400, 'request');
        }
        if (!Number.isInteger(port) || port < 1024 || port > 65535) return reply(400, 'port');
        if (typeof folder !== 'string' || !FOLDER.test(folder)) return reply(400, 'folder');
        const launcher = path.join(folder, 'launcher.ps1');
        if (!existsSync(launcher) || !existsSync(path.join(folder, 'start.ps1'))) return reply(404, 'folder');

        // "start" opens the server in its own window, so it survives closing Vite
        const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
        const command = `start "ATR Photo-to-3D" "${powershell}" -NoProfile -ExecutionPolicy Bypass -File "${launcher}" -Url "atr-photo3d://start?port=${port}"`;
        const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
          cwd: folder, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
        });
        child.on('error', () => reply(500, 'spawn'));
        child.on('spawn', () => reply(200));
      });
    },
  };
}
