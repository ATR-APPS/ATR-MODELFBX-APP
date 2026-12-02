import { t } from '../i18n.js';
import { $ } from '../utils.js';

const URL_STORAGE_KEY = 'atr-photo3d-url';
const DEFAULT_URL = 'http://127.0.0.1:8000';
const SLOTS = ['front', 'back', 'left', 'right', 'top', 'bottom'];

export function createPhotoTo3D({ onModelGenerated }) {
  const modal = $('photo3d-modal');
  const openBtn = $('photo3d-open');
  const closeBtn = $('p3d-close');
  const cancelBtn = $('p3d-cancel');
  const statusDot = $('photo3d-dot');
  const urlInput = $('p3d-url');
  const checkBtn = $('p3d-check');
  const serverStatus = $('p3d-server-status');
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
  let textureSize = 512;
  let octreeRes = 256;
  let maxFaces = 15000;
  let steps = 8;
  let generating = false;
  let serverOnline = false;
  let lastHealth = null;

  function getServerUrl() {
    const raw = (urlInput.value || DEFAULT_URL).trim().replace(/\/+$/, '');
    return raw || DEFAULT_URL;
  }

  try {
    urlInput.value = localStorage.getItem(URL_STORAGE_KEY) || DEFAULT_URL;
  } catch {
    urlInput.value = DEFAULT_URL;
  }

  urlInput.addEventListener('change', () => {
    try {
      localStorage.setItem(URL_STORAGE_KEY, getServerUrl());
    } catch {}
    checkHealth();
  });

  function renderServerStatus() {
    statusDot.classList.toggle('on', serverOnline);
    statusDot.classList.toggle('off', !serverOnline);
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

  async function checkHealth() {
    serverStatus.textContent = t('photo3d.serverChecking');
    serverStatus.classList.remove('online', 'offline');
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
    checkBtn.disabled = active;
    urlInput.disabled = active;
    for (const btn of slotsWrap.querySelectorAll('.p3d-clear')) btn.disabled = active;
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

  // Wire slot inputs and drag-and-drop
  for (const slot of SLOTS) {
    const slotEl = slotsWrap.querySelector(`.p3d-slot[data-slot="${slot}"]`);
    const inputEl = slotEl.querySelector('input[type="file"]');
    const clearBtn = slotEl.querySelector('.p3d-clear');

    slotEl.addEventListener('click', (e) => {
      if (generating || e.target.closest('.p3d-clear')) return;
      inputEl.click();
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
  checkBtn.addEventListener('click', checkHealth);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) close();
  });

  checkHealth();

  return {
    refreshTranslations() {
      renderServerStatus();
    },
  };
}
