// The way to Claude Code on this computer: through Vite during development, through the connector in the published web.
// See connector/atr-claude.mjs

import { buildRequest } from './parts/messages.js';

const LOCAL_APP = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const BASE = LOCAL_APP ? '/__parts' : 'http://127.0.0.1:47321';
const USED_KEY = 'atr-claude-connected';

export class ClaudeError extends Error {
  constructor(code, message = '') {
    super(message);
    this.code = code;
  }
}

// The browser can ask for permission to reach this computer, so it is not tried before the person wants to connect
export const wasConnected = () => LOCAL_APP || localStorage.getItem(USED_KEY) === '1';

// 'granted', 'prompt' or 'denied'; empty in browsers that do not ask for permission to reach this computer
export async function connectionPermission() {
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name })).state;
    } catch {}
  }
  return '';
}

// 'ready', 'missing' (there is no Claude Code) or 'off' (the connector does not answer)
export async function checkClaude() {
  try {
    const response = await fetch(`${BASE}/status`, { method: 'POST' });
    if (!response.ok) return 'off';
    const { ok } = await response.json();
    if (!LOCAL_APP) localStorage.setItem(USED_KEY, '1');
    return ok ? 'ready' : 'missing';
  } catch {
    return 'off';
  }
}

// Resolves to the text of the answer. onParts: how many parts it has written so far
export async function askClaude(body, signal, onParts) {
  let response;
  try {
    response = await fetch(`${BASE}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest(body)),
      signal,
    });
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError)) throw error;
    throw new ClaudeError('off');
  }
  if (!response.ok) throw new ClaudeError((await response.json().catch(() => ({}))).code || 'claude');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let written = '';
  let parts = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new ClaudeError('closed');
    pending += value;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'start') written = '';
      else if (event.type === 'text') {
        written += event.text;
        const count = written.split(/"shape"|"from"|"length"/).length - 1;
        if (count !== parts) onParts(parts = count);
      } else if (event.type === 'error') throw new ClaudeError(event.code, event.message);
      else if (event.type === 'result') return event.text;
    }
  }
}
