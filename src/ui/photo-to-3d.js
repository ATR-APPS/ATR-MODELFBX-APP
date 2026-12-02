import { t } from '../i18n.js';
import { $ } from '../utils.js';

const URL_STORAGE_KEY = 'atr-photo3d-url';
const PATH_STORAGE_KEY = 'atr-photo3d-path';
const DEFAULT_URL = 'http://127.0.0.1:8000';
const START_TIMEOUT = 120;
const ENABLED_STORAGE_KEY = 'atr-photo3d-enabled';
// Seconds before warning: nothing opened on the computer / something opened but the server never answers
const WARN_NOTHING_OPENED = 3;
const WARN_NO_ANSWER = 30;
const STATUS_INTERVAL = 4000;
// Running on this computer with Vite: it can start the server itself, with no Windows link to enable
const LOCAL_APP = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const DEFAULT_PATH = LOCAL_APP ? import.meta.env.PHOTO3D_FOLDER : '';
const SLOTS = ['front', 'back', 'left', 'right', 'top', 'bottom'];

export function createPhotoTo3D({ onModelGenerated }) {
  const modal = $('photo3d-modal');
  const openBtn = $('photo3d-open');
  const closeBtn = $('p3d-close');
  const cancelBtn = $('p3d-cancel');
  const statusDot = $('photo3d-dot');
  const urlInput = $('p3d-url');
  const serverStatus = $('p3d-server-status');
  const startBtn = $('p3d-start');
  const stopBtn = $('p3d-stop');
  const pathInput = $('p3d-path');
  const portInput = $('p3d-port');
  const activateBtn = $('p3d-activate');
  const serverHint = $('p3d-server-hint');
  const notice = $('p3d-notice');
  const noticeCommand = $('p3d-notice-command');
  const noticeCopied = $('p3d-notice-copied');
  const slotsWrap = $('p3d-slots');
  const removeBgEl = $('p3d-remove-bg');
  const texModeWrap = $('p3d-tex-mode');
  const normalMapEl = $('p3d-normal-map');
  const texSizeWrap = $('p3d-tex-size');
  const modeWrap = $('p3d-mode');
  const detailWrap = $('p3d-detail');
  const facesWrap = $('p3d-faces');
  const stepsWrap = $('p3d-steps');
  const seedInput = $('p3d-seed');
  const seedClearBtn = $('p3d-seed-clear');
  const progressEl = $('p3d-progress');
  const progressBar = $('p3d-bar');
  const progressFill = $('p3d-bar-fill');
  const generateBtn = $('p3d-generate');

  const files = { front: null, back: null, left: null, right: null, top: null, bottom: null };
  const previewUrls = { front: null, back: null, left: null, right: null, top: null, bottom: null };

  let modelMode = 'fast';
  let textureMode = 'ai';
  let textureSize = 1024;
  let octreeRes = 256;
  let maxFaces = 15000;
  let steps = 8;
  let generating = false;
  let serverOnline = false;
  let lastHealth = null;
  let starting = false;
  let stopping = false;
  let startSeconds = () => 0;

  function getServerUrl() {
    const raw = (urlInput.value || DEFAULT_URL).trim().replace(/\/+$/, '');
    return raw || DEFAULT_URL;
  }

  try {
    urlInput.value = localStorage.getItem(URL_STORAGE_KEY) || DEFAULT_URL;
    pathInput.value = localStorage.getItem(PATH_STORAGE_KEY) || DEFAULT_PATH;
  } catch {
    urlInput.value = DEFAULT_URL;
    pathInput.value = DEFAULT_PATH;
  }

  function parseServerUrl() {
    try {
      return new URL(getServerUrl());
    } catch {
      return null;
    }
  }

  // Only a server on this computer can be started or stopped from here
  function isLocalServer() {
    const url = parseServerUrl();
    return url?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  }

  function syncPort() {
    const url = parseServerUrl();
    if (url) portInput.value = url.port || (url.protocol === 'https:' ? 443 : 80);
  }

  function saveUrl() {
    try {
      localStorage.setItem(URL_STORAGE_KEY, getServerUrl());
    } catch {}
    syncPort();
    checkHealth();
  }

  syncPort();
  urlInput.addEventListener('change', saveUrl);
  portInput.addEventListener('change', () => {
    const port = Math.round(Number(portInput.value));
    if (port >= 1024 && port <= 65535) {
      const url = parseServerUrl() || new URL(DEFAULT_URL);
      url.port = port;
      urlInput.value = url.href.replace(/\/+$/, '');
    }
    saveUrl();
  });

  // Accepts the folder or any script inside it; null when it is not a usable Windows path
  function getServerFolder() {
    const folder = pathInput.value.trim().replace(/^"|"$/g, '').replaceAll('/', '\\')
      .replace(/\\[^\\]+\.ps1$/i, '').replace(/\\+$/, '');
    return /^[a-z]:\\[^"<>|?*:`$%]+$/i.test(folder) ? folder : null;
  }

  function showServerHint(key) {
    serverHint.dataset.i18n = key;
    serverHint.textContent = t(key);
  }

  showServerHint('photo3d.activateHint');

  const getCommand = (folder) => `powershell -NoProfile -ExecutionPolicy Bypass -File "${folder}\\launcher.ps1" -Install`;

  // Resolves to false when the folder does not contain the server
  async function launchServer(folder, port) {
    if (!LOCAL_APP) {
      const link = document.createElement('a');
      link.href = `atr-photo3d://start?port=${port}`;
      link.click();
      return true;
    }
    const res = await fetch('/__photo3d/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, port }),
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  }

  pathInput.addEventListener('change', () => {
    const folder = getServerFolder();
    if (folder) pathInput.value = folder;
    try {
      localStorage.setItem(PATH_STORAGE_KEY, folder || '');
    } catch {}
    showServerHint(folder ? 'photo3d.activateHint' : 'photo3d.pathInvalid');
  });

  activateBtn.addEventListener('click', async () => {
    const folder = getServerFolder();
    if (!folder) {
      showServerHint('photo3d.pathInvalid');
      pathInput.focus();
      return;
    }
    const command = getCommand(folder);
    try {
      await navigator.clipboard.writeText(command);
      showServerHint('photo3d.copied');
    } catch {
      delete serverHint.dataset.i18n;
      serverHint.textContent = command;
    }
  });

  let startRun = 0;
  let somethingOpened = false;

  // The browser prompt or the server window takes the focus; if neither does, the link is not enabled
  window.addEventListener('blur', () => { somethingOpened = true; });

  function wasEnabledBefore() {
    try {
      return localStorage.getItem(ENABLED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function cancelStart() {
    notice.hidden = true;
    startRun++;
    starting = false;
    renderServerStatus();
  }

  $('p3d-notice-close').addEventListener('click', cancelStart);
  $('p3d-notice-retry').addEventListener('click', () => {
    cancelStart();
    startBtn.click();
  });
  $('p3d-notice-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(noticeCommand.textContent);
      noticeCopied.textContent = t('photo3d.copied');
    } catch {
      getSelection().selectAllChildren(noticeCommand);
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || notice.hidden) return;
    e.stopPropagation();
    cancelStart();
  }, true);

  startBtn.addEventListener('click', async () => {
    if (starting || !isLocalServer()) return;
    const folder = getServerFolder();
    const askForFolder = (hint) => {
      selectTab('server');
      showServerHint(hint);
      pathInput.focus();
    };
    if (!folder) {
      askForFolder('photo3d.pathInvalid');
      return;
    }

    const run = ++startRun;
    starting = true;
    startBtn.disabled = true;
    somethingOpened = false;
    try {
      if (!(await launchServer(folder, Number(parseServerUrl().port) || 80))) {
        starting = false;
        renderServerStatus();
        askForFolder('photo3d.folderNotFound');
        return;
      }
    } catch {
      starting = false;
      renderServerStatus();
      serverStatus.textContent = t('photo3d.startFailed');
      return;
    }
    showServerHint('photo3d.activateHint');

    const begin = Date.now();
    const elapsed = () => Math.floor((Date.now() - begin) / 1000);
    let warned = false;
    const timer = setInterval(() => {
      if (run !== startRun) return;
      renderServerStatus();
      const limit = somethingOpened || wasEnabledBefore() ? WARN_NO_ANSWER : WARN_NOTHING_OPENED;
      if (LOCAL_APP || warned || serverOnline || elapsed() < limit) return;
      warned = true;
      noticeCommand.textContent = getCommand(folder);
      noticeCopied.textContent = '';
      notice.hidden = false;
      $('p3d-notice-copy').focus();
    }, 1000);
    startSeconds = elapsed;
    renderServerStatus();
    while (run === startRun && elapsed() < START_TIMEOUT && !(await probeServer())) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    clearInterval(timer);
    if (run !== startRun) return;
    starting = false;
    if (serverOnline) {
      notice.hidden = true;
      if (!LOCAL_APP) {
        try {
          localStorage.setItem(ENABLED_STORAGE_KEY, '1');
        } catch {}
      }
    }
    renderServerStatus();
    if (!serverOnline) serverStatus.textContent = t('photo3d.startFailed');
  });

  stopBtn.addEventListener('click', async () => {
    if (stopping || generating || !isLocalServer()) return;
    stopping = true;
    renderServerStatus();
    let failure = 'photo3d.stopFailed';
    try {
      const res = await fetch(`${getServerUrl()}/shutdown`, { method: 'POST', signal: AbortSignal.timeout(5000) });
      if (res.status === 409) failure = 'photo3d.stopBusy';
      if (res.ok) {
        for (let i = 0; i < 10 && (await probeServer()); i++) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    } catch {
      await probeServer();
    }
    stopping = false;
    renderServerStatus();
    if (serverOnline) serverStatus.textContent = t(failure);
  });

  function renderServerStatus() {
    statusDot.classList.toggle('on', serverOnline);
    statusDot.classList.toggle('off', !serverOnline);
    startBtn.hidden = serverOnline || !isLocalServer();
    startBtn.disabled = starting || generating;
    stopBtn.hidden = !serverOnline || !isLocalServer();
    stopBtn.disabled = stopping || generating;
    if (stopping) {
      serverStatus.textContent = t('photo3d.stopping');
      serverStatus.classList.remove('online', 'offline');
      return;
    }
    if (starting && !serverOnline) {
      serverStatus.textContent = t('photo3d.starting', { seconds: startSeconds() });
      serverStatus.classList.remove('online', 'offline');
      return;
    }
    if (serverOnline && lastHealth) {
      const gpu = lastHealth.gpu ? `${lastHealth.gpu}${lastHealth.vram_gb ? ` (${lastHealth.vram_gb} GB)` : ''}` : 'CPU';
      serverStatus.textContent = t('photo3d.serverOnline', { gpu });
      serverStatus.classList.add('online');
      serverStatus.classList.remove('offline');
    } else {
      serverStatus.textContent = t('photo3d.serverOffline');
      serverStatus.classList.remove('online');
      serverStatus.classList.add('offline');
    }
  }

  async function probeServer() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${getServerUrl()}/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      lastHealth = await res.json();
      serverOnline = Boolean(lastHealth?.ok);
    } catch {
      lastHealth = null;
      serverOnline = false;
    }
    return serverOnline;
  }

  async function checkHealth() {
    if (!starting && !stopping) {
      serverStatus.textContent = t('photo3d.serverChecking');
      serverStatus.classList.remove('online', 'offline');
    }
    await probeServer();
    renderServerStatus();
    updateGenerateState();
  }

  function setSlotFile(slot, file) {
    if (previewUrls[slot]) {
      URL.revokeObjectURL(previewUrls[slot]);
      previewUrls[slot] = null;
    }
    files[slot] = file || null;
    const slotEl = slotsWrap.querySelector(`.p3d-slot[data-slot="${slot}"]`);
    const imgEl = slotEl.querySelector('.p3d-preview');
    const clearBtn = slotEl.querySelector('.p3d-clear');
    const placeholder = slotEl.querySelector('.p3d-placeholder');

    if (file) {
      const url = URL.createObjectURL(file);
      previewUrls[slot] = url;
      imgEl.src = url;
      imgEl.hidden = false;
      clearBtn.hidden = false;
      placeholder.hidden = true;
      slotEl.classList.add('has-file');
    } else {
      imgEl.removeAttribute('src');
      imgEl.hidden = true;
      clearBtn.hidden = true;
      placeholder.hidden = false;
      slotEl.classList.remove('has-file');
    }
    updateGenerateState();
  }

  function updateGenerateState() {
    generateBtn.disabled = generating || !files.front;
  }

  function setGenerating(active) {
    generating = active;
    closeBtn.disabled = active;
    cancelBtn.disabled = active;
    for (const el of [urlInput, pathInput, portInput]) el.disabled = active;
    startBtn.disabled = active || starting;
    stopBtn.disabled = active || stopping;
    for (const btn of slotsWrap.querySelectorAll('.p3d-clear, .p3d-paste')) btn.disabled = active;
    updateGenerateState();
  }

  function open() {
    modal.hidden = false;
    checkHealth();
  }

  function close() {
    if (generating) return;
    modal.hidden = true;
    progressEl.textContent = '';
  }

  // Pasting goes to the slot under the mouse, otherwise to the last one clicked or focused
  let selectedSlot = 'front';
  let hoveredSlot = null;

  function renderPasteTarget() {
    const target = hoveredSlot || selectedSlot;
    for (const el of slotsWrap.children) el.classList.toggle('selected', el.dataset.slot === target);
  }

  function pasteImage(slot, file) {
    selectedSlot = slot;
    progressEl.textContent = file ? '' : t('photo3d.pasteEmpty');
    if (file) setSlotFile(slot, file);
    renderPasteTarget();
  }

  async function pasteFromClipboard(slot) {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((name) => name.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        if (!generating) pasteImage(slot, new File([blob], `${slot}.${type.split('/')[1]}`, { type }));
        return;
      }
      if (!generating) pasteImage(slot, null);
    } catch {
      if (!generating) progressEl.textContent = t('photo3d.pasteBlocked');
    }
  }

  window.addEventListener('paste', (e) => {
    if (modal.hidden || generating) return;
    const image = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (!image && e.target.closest?.('input')) return;
    e.preventDefault();
    pasteImage(hoveredSlot || selectedSlot, image);
  });

  // Wire slot inputs, paste and drag-and-drop
  for (const slot of SLOTS) {
    const slotEl = slotsWrap.querySelector(`.p3d-slot[data-slot="${slot}"]`);
    const inputEl = slotEl.querySelector('input[type="file"]');
    const clearBtn = slotEl.querySelector('.p3d-clear');

    slotEl.addEventListener('click', (e) => {
      if (generating || e.target.closest('.p3d-clear, .p3d-paste')) return;
      inputEl.click();
    });
    slotEl.addEventListener('keydown', (e) => {
      if (e.target !== slotEl || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      if (!generating) inputEl.click();
    });
    slotEl.addEventListener('focusin', () => {
      selectedSlot = slot;
      renderPasteTarget();
    });
    slotEl.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      hoveredSlot = slot;
      renderPasteTarget();
    });
    slotEl.addEventListener('pointerleave', () => {
      hoveredSlot = null;
      renderPasteTarget();
    });
    slotEl.querySelector('.p3d-paste').addEventListener('click', () => {
      if (!generating) pasteFromClipboard(slot);
    });

    inputEl.addEventListener('change', () => {
      if (inputEl.files?.length) setSlotFile(slot, inputEl.files[0]);
      inputEl.value = '';
    });

    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!generating) setSlotFile(slot, null);
    });

    slotEl.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      slotEl.classList.add('over');
    });
    slotEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    slotEl.addEventListener('dragleave', (e) => {
      e.stopPropagation();
      slotEl.classList.remove('over');
    });
    slotEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      slotEl.classList.remove('over');
      if (generating) return;
      const dropped = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (dropped.length === 1) {
        setSlotFile(slot, dropped[0]);
      } else if (dropped.length > 1) {
        let idx = SLOTS.indexOf(slot);
        for (const f of dropped) {
          while (idx < SLOTS.length && files[SLOTS[idx]]) idx++;
          if (idx >= SLOTS.length) break;
          setSlotFile(SLOTS[idx], f);
          idx++;
        }
      }
    });
  }

  renderPasteTarget();

  // Prevent drops anywhere on the modal from triggering the background model dropper
  for (const evt of ['dragenter', 'dragover', 'drop']) {
    modal.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }

  function selectSegButton(wrap, attr, value) {
    for (const btn of wrap.querySelectorAll('button')) {
      btn.classList.toggle('on', btn.dataset[attr] === String(value));
    }
  }

  const tabs = $('p3d-tabs').querySelectorAll('button');
  function selectTab(name) {
    for (const tab of tabs) {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('on', active);
      tab.setAttribute('aria-selected', String(active));
      $(`p3d-${tab.dataset.tab}`).hidden = !active;
    }
  }
  for (const tab of tabs) tab.addEventListener('click', () => selectTab(tab.dataset.tab));

  for (const btn of modeWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      modelMode = btn.dataset.mode;
      selectSegButton(modeWrap, 'mode', modelMode);
      if (modelMode === 'quality' || modelMode === 'v21') {
        steps = 35;
        octreeRes = 384;
      } else {
        steps = 8;
        octreeRes = 256;
      }
      selectSegButton(stepsWrap, 'steps', steps);
      selectSegButton(detailWrap, 'res', octreeRes);
    });
  }

  for (const btn of texSizeWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      textureSize = Number(btn.dataset.size);
      for (const other of texSizeWrap.querySelectorAll('button')) {
        other.classList.toggle('on', other === btn);
      }
    });
  }

  for (const btn of detailWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      octreeRes = Number(btn.dataset.res);
      for (const other of detailWrap.querySelectorAll('button')) {
        other.classList.toggle('on', other === btn);
      }
    });
  }

  for (const btn of facesWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      maxFaces = Number(btn.dataset.faces);
      for (const other of facesWrap.querySelectorAll('button')) {
        other.classList.toggle('on', other === btn);
      }
    });
  }

  for (const btn of stepsWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      steps = Number(btn.dataset.steps);
      for (const other of stepsWrap.querySelectorAll('button')) {
        other.classList.toggle('on', other === btn);
      }
    });
  }

  for (const btn of texModeWrap.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      textureMode = btn.dataset.texmode;
      selectSegButton(texModeWrap, 'texmode', textureMode);
      const hasTex = textureMode !== 'none';
      $('p3d-tex-row').hidden = !hasTex;
      $('p3d-normal-row').hidden = !hasTex;
    });
  }

  seedClearBtn.addEventListener('click', () => {
    seedInput.value = '';
  });

  generateBtn.addEventListener('click', async () => {
    if (generating || !files.front) return;
    setGenerating(true);

    const start = Date.now();
    let currentStage = null;
    let currentProgress = 0;
    progressBar.hidden = false;
    progressFill.style.width = '0%';

    const updateTimer = () => {
      const secs = Math.floor((Date.now() - start) / 1000);
      const key = currentStage && currentStage !== 'idle'
        ? `photo3d.stage.${currentStage}`
        : 'photo3d.generating';
      const label = t(key, { seconds: secs });
      progressEl.textContent = currentProgress > 0 ? `${currentProgress}% · ${label}` : label;
      progressFill.style.width = `${currentProgress}%`;
    };
    updateTimer();
    const timerId = setInterval(updateTimer, 500);
    const pollId = setInterval(async () => {
      try {
        const h = await fetch(`${getServerUrl()}/health`);
        if (h.ok) {
          const data = await h.json();
          if (data?.stage) currentStage = data.stage;
          if (typeof data?.progress === 'number') currentProgress = data.progress;
          updateTimer();
        }
      } catch {}
    }, 1000);

    try {
      const form = new FormData();
      for (const slot of SLOTS) {
        if (files[slot]) form.append(slot, files[slot]);
      }
      form.append('remove_bg', String(removeBgEl.checked));
      form.append('texture_mode', textureMode);
      form.append('normal_map', String(normalMapEl.checked));
      form.append('model_mode', modelMode);
      form.append('texture_size', String(textureSize));
      form.append('octree_resolution', String(octreeRes));
      form.append('max_faces', String(maxFaces));
      form.append('steps', String(steps));
      const seedVal = seedInput.value.trim();
      if (seedVal !== '') form.append('seed', seedVal);

      const res = await fetch(`${getServerUrl()}/generate`, {
        method: 'POST',
        body: form,
      });

      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const err = await res.json();
          if (err?.detail) msg = err.detail;
        } catch {}
        throw new Error(msg);
      }

      const usedSeed = res.headers.get('X-Seed');
      if (usedSeed && seedInput.value.trim() === '') seedInput.placeholder = usedSeed;
      const blob = await res.blob();
      const glbFile = new File([blob], 'photo-model.glb', { type: 'model/gltf-binary' });
      clearInterval(timerId);
      clearInterval(pollId);
      progressBar.hidden = true;
      setGenerating(false);
      close();
      await onModelGenerated(glbFile);
    } catch (error) {
      clearInterval(timerId);
      clearInterval(pollId);
      progressBar.hidden = true;
      setGenerating(false);
      const msg = error?.name === 'TypeError'
        ? t('photo3d.errorConnect')
        : error?.message || String(error);
      progressEl.textContent = t('photo3d.error', { message: msg });
    }
  });

  openBtn.addEventListener('click', open);
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) close();
  });

  checkHealth();

  // Keep the status up to date while the window is open; render only on changes to preserve messages
  setInterval(async () => {
    if (modal.hidden || document.hidden || starting || stopping || generating) return;
    const before = serverOnline;
    await probeServer();
    if (serverOnline !== before && !starting && !stopping) renderServerStatus();
  }, STATUS_INTERVAL);

  return {
    refreshTranslations() {
      renderServerStatus();
    },
  };
}
