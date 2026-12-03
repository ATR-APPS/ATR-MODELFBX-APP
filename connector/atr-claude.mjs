// Connects the published web with the Claude Code installed on this computer.
//   node atr-claude.mjs install     copies it to the user's folder, starts it, and starts it again with Windows
//   node atr-claude.mjs uninstall   removes everything
//   node atr-claude.mjs serve       only runs it, in this window
// Claude runs without tools: it reads the text and images of the request and answers with text.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const VERSION = 1;
export const PORT = 47321;
// Other websites cannot use it: browsers always send the real origin
const WEB = 'https://atr-apps.github.io';
const MODELS = ['opus', 'sonnet'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BODY = 40 * 1024 * 1024;
const MAX_SYSTEM = 200000;
const MAX_BLOCKS = 60;
const TIMEOUT = 20 * 60 * 1000;

// ---- Claude Code

// Windows does not always give the same PATH to the programs that start with it
function findClaude() {
  const home = os.homedir();
  const windows = process.platform === 'win32';
  const npm = path.join(process.env.APPDATA || home, 'npm', 'node_modules', '@anthropic-ai', 'claude-code');
  const candidates = [
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((folder) => path.join(folder.replaceAll('"', ''), windows ? 'claude.exe' : 'claude')),
    path.join(home, '.local', 'bin', windows ? 'claude.exe' : 'claude'),
    ...(windows ? [path.join(npm, 'bin', 'claude.exe'), path.join(npm, 'cli.js')] : []),
  ];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) return null;
  return file.endsWith('.js') ? [process.execPath, file] : [file];
}

// Keeps these runs independent when this was started from a Claude Code session
function cleanEnv() {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

const claudeVersion = () => new Promise((resolve) => {
  const command = findClaude();
  if (!command) return resolve('');
  return execFile(command[0], [...command.slice(1), '--version'], { timeout: 15000, windowsHide: true, env: cleanEnv() }, (error, stdout) => resolve(error ? '' : stdout.trim()));
});

function runClaude({ model, system, content }, send) {
  const command = findClaude();
  if (!command) {
    send({ type: 'error', code: 'missing' });
    return { kill() {} };
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'atr-claude-'));
  const prompt = path.join(folder, 'system.md');
  fs.writeFileSync(prompt, system);
  const child = spawn(command[0], [
    ...command.slice(1),
    '-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt-file', prompt, '--model', model, '--effort', 'high',
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  ], { cwd: os.tmpdir(), env: cleanEnv(), windowsHide: true });

  let pending = '';
  let errors = '';
  let finished = false;
  const finish = (event) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    send(event);
  };
  const timer = setTimeout(() => {
    finish({ type: 'error', code: 'timeout' });
    child.kill();
  }, TIMEOUT);

  const onEvent = (event) => {
    if (event.type === 'stream_event') {
      const { type, delta } = event.event;
      if (type === 'message_start') send({ type: 'start' });
      else if (type === 'content_block_delta' && delta.type === 'text_delta') send({ type: 'text', text: delta.text });
    } else if (event.type === 'result') {
      if (event.is_error || event.subtype !== 'success') finish({ type: 'error', code: 'claude', message: String(event.result || event.subtype).slice(0, 400) });
      else finish({ type: 'result', text: event.result });
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      try {
        onEvent(JSON.parse(line));
      } catch {}
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-400); });
  child.stdin.on('error', () => {});
  const clean = () => fs.rm(folder, { recursive: true, force: true }, () => {});
  child.on('error', (error) => {
    clean();
    finish({ type: 'error', code: error.code === 'ENOENT' ? 'missing' : 'claude', message: error.message });
  });
  child.on('close', () => {
    clean();
    finish({ type: 'error', code: 'claude', message: errors.trim() || 'Claude closed without an answer' });
  });
  child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  return child;
}

// ---- Requests

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Copies only the known fields, so nothing else reaches Claude Code
function checkBlock(block) {
  if (block?.type === 'text' && typeof block.text === 'string') return { type: 'text', text: block.text };
  const { media_type: type, data } = block?.source || {};
  if (block?.type !== 'image' || !IMAGE_TYPES.includes(type) || typeof data !== 'string' || !/^[a-z0-9+/]+=*$/i.test(data)) throw new Error('block');
  return { type: 'image', source: { type: 'base64', media_type: type, data } };
}

function checkRequest({ model, system, content }) {
  if (!MODELS.includes(model) || typeof system !== 'string' || !system || system.length > MAX_SYSTEM) throw new Error('request');
  if (!Array.isArray(content) || !content.length || content.length > MAX_BLOCKS) throw new Error('content');
  return { model, system, content: content.map(checkBlock) };
}

let active = null;

// The caller has already checked where the request comes from
export async function handleClaude(req, res) {
  const reply = (status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  if (req.url === '/status') {
    const version = await claudeVersion();
    return reply(200, { ok: Boolean(version), version, connector: VERSION });
  }
  if (req.url !== '/generate') return reply(404, { code: 'request' });
  if (active) return reply(409, { code: 'busy' });

  const job = {};
  active = job;
  const release = () => { if (active === job) active = null; };
  let request;
  try {
    request = checkRequest(await readJson(req));
  } catch {
    release();
    return reply(400, { code: 'request' });
  }
  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Cache-Control', 'no-store');
  let child = null;
  res.on('close', () => {
    release();
    child?.kill();
  });
  child = runClaude(request, (event) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    if (event.type === 'result' || event.type === 'error') {
      release();
      res.end();
    }
  });
  return undefined;
}

// ---- Server

const FOLDER = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'ATR-Claude');
const INSTALLED = path.join(FOLDER, 'atr-claude.mjs');
// Only programs of this user can read it, so a website cannot stop the server
const KEY_FILE = path.join(FOLDER, 'key.txt');

function serve(origins) {
  const hosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  const key = randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    const { host, origin } = req.headers;
    if (hosts.includes(host) && req.method === 'POST' && req.url === '/stop' && !origin && req.headers.authorization === key) {
      res.end(() => process.exit(0));
      return;
    }
    if (!hosts.includes(host) || !origins.includes(origin)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }
    handleClaude(req, res).catch(() => res.destroy());
  });
  server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? 'It is already running.' : error.message);
    process.exit(1);
  });
  // Only this computer can reach it, not the network
  server.listen(PORT, '127.0.0.1', () => {
    fs.mkdirSync(FOLDER, { recursive: true });
    fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
    console.log(`Connected: http://127.0.0.1:${PORT}`);
  });
}

// ---- Installation

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'ATR-Claude';
const spanish = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('es');
const say = (es, en) => console.log(spanish ? es : en);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const reg = (...args) => execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args, { stdio: 'ignore', windowsHide: true });

async function isRunning() {
  try {
    await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function stop() {
  if (!fs.existsSync(KEY_FILE)) return;
  try {
    await fetch(`http://127.0.0.1:${PORT}/stop`, { method: 'POST', headers: { Authorization: fs.readFileSync(KEY_FILE, 'utf8') }, signal: AbortSignal.timeout(3000) });
  } catch {}
  for (let i = 0; i < 20 && await isRunning(); i++) await wait(150);
}

// Without a window, and it stays when this one is closed
function start(file) {
  spawn(process.execPath, [file, 'serve'], { cwd: path.dirname(file), detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function uninstall() {
  await stop();
  try {
    reg('delete', RUN_KEY, '/v', RUN_NAME, '/f');
  } catch {}
  fs.rmSync(FOLDER, { recursive: true, force: true });
  say('Listo: el conector se quitó de esta PC.', 'Done: the connector was removed from this computer.');
}

async function install(ask) {
  if (process.platform !== 'win32') {
    say('La instalación es solo para Windows. Aquí usa: node atr-claude.mjs serve', 'The installation is only for Windows. Here, use: node atr-claude.mjs serve');
    return;
  }
  if (ask && fs.existsSync(INSTALLED)) {
    const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(spanish
      ? 'El conector ya está instalado. Enter para actualizarlo, o escribe Q para quitarlo: '
      : 'The connector is already installed. Enter to update it, or type Q to remove it: ');
    terminal.close();
    if (answer.trim().toLowerCase() === 'q') {
      await uninstall();
      return;
    }
  }
  await stop();
  fs.mkdirSync(FOLDER, { recursive: true });
  fs.copyFileSync(fileURLToPath(import.meta.url), INSTALLED);
  reg('add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', `"${process.execPath}" "${INSTALLED}" start`, '/f');
  start(INSTALLED);
  let running = false;
  for (let i = 0; i < 30 && !running; i++) {
    await wait(200);
    running = await isRunning();
  }
  if (!running) {
    say('No se pudo iniciar el conector.', 'The connector could not start.');
    process.exitCode = 1;
    return;
  }
  const version = await claudeVersion();
  if (version) say(`Listo. Claude Code ${version}\nVuelve a la web: ya está conectada. Se iniciará solo con Windows.`, `Done. Claude Code ${version}\nGo back to the web: it is connected. It will start with Windows.`);
  else say('El conector funciona, pero falta Claude Code. Instálalo desde https://claude.com/claude-code e inicia sesión.', 'The connector works, but Claude Code is missing. Install it from https://claude.com/claude-code and sign in.');
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const [task, ...options] = process.argv.slice(2);
  // To try a copy of the web: --origin=http://localhost:4173
  const extra = options.filter((option) => option.startsWith('--origin=')).map((option) => option.slice(9));
  if (task === 'install') await install(!options.includes('--yes'));
  else if (task === 'uninstall') await uninstall();
  else if (task === 'start') start(fileURLToPath(import.meta.url));
  else if (task === 'serve') serve([WEB, ...extra]);
  else console.log('node atr-claude.mjs install | uninstall | serve');
}
