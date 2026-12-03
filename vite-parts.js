import fs from 'node:fs';
import path from 'node:path';
import { handleClaude } from './connector/atr-claude.mjs';

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const read = (file) => fs.readFileSync(path.resolve(import.meta.dirname, 'connector', file), 'utf8').replaceAll('\r\n', '\n');

export function partsBuilder() {
  return {
    name: 'parts-builder',
    // Development: the page opened on this computer talks to Claude Code without the connector
    configureServer(server) {
      server.middlewares.use('/__parts', (req, res) => {
        // Only this page, opened on this computer: never other websites or devices on the network
        const { host = '', origin } = req.headers;
        if (req.method !== 'POST' || !LOCAL_HOST.test(host) || origin !== `http://${host}`) {
          res.statusCode = 403;
          res.end();
          return;
        }
        handleClaude(req, res).catch(() => res.destroy());
      });
    },
    // Published web: a single file that installs the connector, with the connector inside
    generateBundle() {
      const source = `${read('install.cmd').replaceAll('\n', '\r\n')}//#connector\r\n${read('atr-claude.mjs')}`;
      this.emitFile({ type: 'asset', fileName: 'connect-claude.cmd', source });
    },
  };
}
