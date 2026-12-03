import { t } from '../i18n.js';
import { $, formatInt } from '../utils.js';
import { buildModel, disposeModel, exportModel, parseSpec } from '../parts/build.js';
import { buildMinecraft, isMinecraft } from '../parts/minecraft.js';
import { parseExtras } from '../parts/particles.js';
import { renderPoses, renderSheet } from '../parts/render.js';

const SPEC_KEY = 'atr-parts-spec';
const PHOTOS_KEY = 'atr-parts-photos';
const OPTIONS_KEY = 'atr-parts-options';
const MAX_IMAGES = 6;
const MAX_IMAGE_SIDE = 1568;
const MIN_TRIANGLES = 300;
const MAX_TRIANGLES = 100000;
const imageIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l4.5-4.5L12 15l3-3 5 5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="15.5" cy="9" r="1.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
// Claude Code runs on this computer, behind the Vite server: the published web cannot reach it
const LOCAL_APP = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const CHOICES = {
  triangles: ['2000', '5000', '15000', '40000'],
  textureSize: ['256', '512', '1024', '2048'],
  style: ['image', 'lowpoly', 'cartoon', 'scifi', 'gta', 'minecraft'],
  kind: ['auto', 'item', 'block', 'entity'],
  cubes: ['30', '60', '120', '250'],
  pixels: ['16', '32', '64'],
  animations: ['none', 'basic', 'full'],
  motion: ['off', 'on'],
  particles: ['off', 'on'],
  texture: ['flat', 'detailed'],
  shading: ['auto', 'flat', 'smooth'],
  model: ['sonnet', 'opus'],
  reviews: ['0', '1', '2'],
};
// Presets: each style starts from its natural options, which can still be changed afterwards
const STYLE_OPTIONS = {
  image: {},
  lowpoly: { triangles: '5000', textureSize: '1024', texture: 'flat', shading: 'auto' },
  cartoon: { triangles: '12000', textureSize: '1024', texture: 'flat', shading: 'smooth' },
  scifi: { triangles: '10000', textureSize: '2048', texture: 'detailed', shading: 'auto' },
  gta: { triangles: '8000', textureSize: '2048', texture: 'detailed', shading: 'auto' },
  minecraft: {},
};
const DEFAULTS = { triangles: '5000', textureSize: '1024', style: 'image', texture: 'flat', shading: 'auto', kind: 'auto', cubes: '60', pixels: '16', animations: 'basic', motion: 'on', particles: 'on', model: 'opus', reviews: '1' };

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without space, an old value would not match the rest
    localStorage.removeItem(key);
  }
}

async function toDataUrl(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  // Transparent images need a background where both black and white parts are visible
  context.fillStyle = '#808080';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.92);
}

async function toPixels(dataUrl) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

const nativeOf = ({ bbmodel, kind, cubes, frames, emitters, animations, box }) => ({ json: bbmodel, pack: true, kind, cubes, frames, emitters, animations, box });

class PartsError extends Error {
  constructor(code, message = '') {
    super(message);
    this.code = code;
  }
}

export function createPartsBuilder({ onModelGenerated }) {
  const modal = $('pb-modal');
  const dropZone = $('pb-drop');
  const fileInput = $('pb-file');
  const thumbs = $('pb-thumbs');
  const notes = $('pb-notes');
  const trianglesInput = $('pb-triangles');
  const styleHint = $('pb-style-hint');
  const status = $('pb-status');
  const current = $('pb-current');
  const progress = $('pb-progress');
  const bar = $('pb-bar');
  const applyBtn = $('pb-apply');
  const modifyBtn = $('pb-modify');
  const animateBtn = $('pb-animate');
  const generateBtn = $('pb-generate');

  const options = { ...DEFAULTS };
  const stored = read(OPTIONS_KEY) || {};
  for (const key of Object.keys(DEFAULTS)) {
    if (CHOICES[key].includes(stored[key]) || (key === 'triangles' && Number(stored[key]) >= MIN_TRIANGLES)) options[key] = stored[key];
  }

  let images = [];
  let spec = read(SPEC_KEY);
  if (!Array.isArray(spec?.cubes || spec?.parts) || !Array.isArray(spec?.materials)) spec = null;
  // References of the current model: its textures can contain pieces of them
  let photos = (spec && read(PHOTOS_KEY)) || [];
  let built = 0;
  let available = null;
  let version = '';
  let job = null;

  const buildOptions = () => ({
    triangles: Number(options.triangles),
    textureSize: Number(options.textureSize),
    detailed: options.texture === 'detailed',
    shading: options.shading,
  });

  const isMob = () => isMinecraft(spec) && (['auto', 'entity'].includes(options.kind) && (options.kind === 'entity' || spec.kind === 'entity'));

  function render() {
    const busy = Boolean(job);
    for (const group of modal.querySelectorAll('[data-option]')) {
      for (const button of group.children) {
        const on = button.dataset.value === options[group.dataset.option];
        button.classList.toggle('on', on);
        button.setAttribute('aria-checked', String(on));
        button.disabled = busy;
      }
    }
    for (const row of modal.querySelectorAll('[data-for]')) row.hidden = (row.dataset.for === 'minecraft') !== (options.style === 'minecraft');
    $('pb-animations').hidden = options.style !== 'minecraft' || ['item', 'block'].includes(options.kind);
    if (document.activeElement !== trianglesInput) trianglesInput.value = options.triangles;
    styleHint.textContent = t(`parts.styleHint.${options.style}`);
    trianglesInput.disabled = notes.disabled = busy;
    dropZone.classList.toggle('disabled', busy);

    applyBtn.hidden = modifyBtn.hidden = !spec;
    applyBtn.disabled = busy;
    animateBtn.hidden = !isMinecraft(spec);
    animateBtn.disabled = busy || !available;
    modifyBtn.disabled = busy || !available || !notes.value.trim();
    generateBtn.disabled = busy || !available || (!images.length && !notes.value.trim());

    current.hidden = !spec;
    if (spec) {
      const name = String(spec.name || 'model');
      if (isMinecraft(spec)) current.textContent = t('parts.currentCubes', { name, cubes: built || spec.cubes.length });
      else current.textContent = built
        ? t('parts.currentBuilt', { name, parts: spec.parts.length, triangles: formatInt(built) })
        : t('parts.current', { name, parts: spec.parts.length });
    }

    status.classList.toggle('online', available === true);
    status.classList.toggle('offline', available === false);
    if (available) status.textContent = t('parts.ready', { version });
    else if (available === null) status.textContent = t('parts.checking');
    else status.textContent = t(LOCAL_APP ? 'parts.missing' : 'parts.localOnly');
  }

  function renderImages() {
    for (const image of thumbs.querySelectorAll('img')) URL.revokeObjectURL(image.src);
    thumbs.replaceChildren(...images.map((file, i) => {
      const item = document.createElement('div');
      item.className = 'pb-thumb';
      const image = Object.assign(document.createElement('img'), { src: URL.createObjectURL(file), alt: '' });
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'p3d-clear', textContent: '×' });
      remove.setAttribute('aria-label', t('parts.removeImage'));
      remove.onclick = () => {
        if (job) return;
        images = images.filter((_, index) => index !== i);
        renderImages();
      };
      item.append(image, remove);
      return item;
    }));
    render();
  }

  function addImages(list) {
    if (job) return;
    const added = [...list].filter((file) => file.type.startsWith('image/'));
    if (!added.length) return;
    progress.textContent = images.length + added.length > MAX_IMAGES ? t('parts.tooMany', { max: MAX_IMAGES }) : '';
    images = [...images, ...added].slice(0, MAX_IMAGES);
    renderImages();
  }

  async function checkStatus() {
    if (!LOCAL_APP) {
      available = false;
      render();
      return;
    }
    try {
      const response = await fetch('/__parts/status', { method: 'POST' });
      const data = await response.json();
      available = Boolean(data.ok);
      version = data.version || '';
    } catch {
      available = false;
    }
    render();
  }

  async function askClaude(body, signal, onParts, parse = parseSpec) {
    const response = await fetch('/__parts/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw new PartsError((await response.json().catch(() => ({}))).code || 'claude');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new PartsError('closed');
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'progress') onParts(event.parts);
        else if (event.type === 'error') throw new PartsError(event.code, event.message);
        else if (event.type === 'result') {
          try {
            return parse(event.text);
          } catch {
            throw new PartsError('answer');
          }
        }
      }
    }
  }

  function describe(error) {
    const known = ['missing', 'timeout', 'busy', 'answer', 'closed'];
    if (known.includes(error.code)) return t(`parts.error.${error.code}`);
    return t('parts.error.other', { message: error.message || error.code || String(error) });
  }

  // Lets the browser show the last message before a heavy synchronous step
  const paint = () => new Promise((resolve) => { setTimeout(resolve, 30); });

  function checkedBuild(candidate, pixels) {
    const result = isMinecraft(candidate)
      ? buildMinecraft(candidate, { kind: options.kind, cubes: Number(options.cubes), pixels: Number(options.pixels), still: options.motion === 'off', particles: options.particles === 'on' })
      : buildModel(candidate, { ...buildOptions(), photos: pixels });
    if (!result.triangles) throw new PartsError('answer');
    return result;
  }

  // mode: "animate" only writes the animations of the current mob,
  // "new" starts from the images, "modify" applies the notes to the current model, "apply" only rebuilds it
  async function run(mode) {
    if (job) return;
    const controller = new AbortController();
    job = controller;
    const begin = Date.now();
    let stage = { key: 'parts.stage.building' };
    const show = () => {
      const seconds = Math.floor((Date.now() - begin) / 1000);
      progress.textContent = `${t(stage.key, stage.params)} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    };
    const setStage = (key, params) => {
      stage = { key, params };
      show();
    };
    const timer = setInterval(show, 500);
    bar.hidden = false;
    render();
    show();

    let result = null;
    let warning = '';
    try {
      let candidate = spec;
      let references = photos;
      if (mode !== 'apply') {
        const added = await Promise.all(images.map(toDataUrl));
        // A change keeps the order of the first references, because the model points to them by number
        references = mode === 'new' ? added : [...new Set([...photos, ...added])].slice(0, MAX_IMAGES);
      }
      let pixels = await Promise.all(references.map(toPixels));
      if (mode !== 'apply') {
        const request = {
          model: options.model,
          images: references,
          kind: options.kind,
          cubes: options.cubes,
          pixels: options.pixels,
          motion: options.motion === 'on',
          particles: options.particles === 'on',
          triangles: options.triangles,
          detailed: options.texture === 'detailed',
          style: options.style,
          notes: notes.value.trim(),
        };
        const ask = async (extra, thinking, writing, params) => {
          setStage(thinking, params);
          let answer = await askClaude({ ...request, ...extra }, controller.signal, (parts) => setStage(writing, { ...params, parts }));
          // A change of the cubes keeps the movements, unless it is another model
          for (const field of ['animations', 'textureAnimation', 'particles']) {
            if (extra.spec?.[field] && !answer[field]) answer = { ...answer, [field]: extra.spec[field] };
          }
          setStage('parts.stage.building');
          await paint();
          // The previous version is only replaced by one that can be built
          const next = checkedBuild(answer, pixels);
          if (result) disposeModel(result.group);
          result = next;
          candidate = answer;
        };

        // Movements are written apart, over the finished model, so they never change its cubes
        const animate = async () => {
          const changing = mode === 'animate' && request.notes && candidate.animations;
          const base = { task: 'animate', model: options.model, animations: options.animations, particles: request.particles, notes: request.notes };
          const still = checkedBuild({ ...candidate, animations: undefined }, pixels);
          const sheet = renderSheet(still.group);
          disposeModel(still.group);
          const write = async (extra, stage) => {
            setStage(stage, { parts: 0 });
            const extras = await askClaude({ ...base, render: sheet, ...extra }, controller.signal, (parts) => setStage(stage, { parts }), (text) => parseExtras(text, 'animations'));
            setStage('parts.stage.building');
            await paint();
            const answer = { ...candidate, ...extras };
            const next = checkedBuild(answer, pixels);
            if (!next.clips.length && !(extras.particles && !extras.animations)) {
              disposeModel(next.group);
              throw new PartsError('answer');
            }
            if (result) disposeModel(result.group);
            result = next;
            candidate = answer;
            return extras;
          };
          const first = await write({ spec: { ...candidate, animations: changing ? candidate.animations : undefined } }, 'parts.stage.animating');
          if (options.reviews === '0' || !first.animations) return;
          try {
            await write({ review: true, spec: candidate, poses: renderPoses(result.group, result.clips), problems: result.problems }, 'parts.stage.animationReview');
          } catch (error) {
            if (controller.signal.aborted) throw error;
            warning = t('parts.reviewFailed', { message: describe(error) });
          }
        };

        const animateTexture = async () => {
          const before = checkedBuild(candidate, pixels);
          const sheet = renderSheet(before.group);
          disposeModel(before.group);
          setStage('parts.stage.textureMotion');
          const body = { task: 'texture', model: options.model, particles: request.particles, notes: request.notes, spec: candidate, render: sheet };
          const extras = await askClaude(body, controller.signal, () => {}, (text) => parseExtras(text, 'textureAnimation'));
          setStage('parts.stage.building');
          await paint();
          candidate = { ...candidate, ...extras };
          result = checkedBuild(candidate, pixels);
          if (!result.frames && !result.emitters.length) throw new PartsError('answer');
        };

        if (mode === 'animate' && isMob()) await animate();
        else if (mode === 'animate') {
          options.motion = 'on';
          save(OPTIONS_KEY, options);
          await animateTexture();
        }
        else if (mode === 'modify') {
          const before = checkedBuild(spec, pixels);
          const sheet = renderSheet(before.group);
          disposeModel(before.group);
          let extra = { spec, render: sheet, problems: before.problems };
          // Cubes and meshes are described differently: the other kind is built again, using the current model as reference
          if (isMinecraft(spec) !== (options.style === 'minecraft')) {
            references = [...references.slice(0, MAX_IMAGES - 1), sheet];
            pixels = await Promise.all(references.map(toPixels));
            extra = { images: references };
          }
          await ask(extra, 'parts.stage.looking', 'parts.stage.writing');
        } else {
          await ask({}, 'parts.stage.looking', 'parts.stage.writing');
          const total = Number(options.reviews);
          for (let i = 1; i <= total; i++) {
            const extra = { review: true, notes: request.notes, spec: candidate, render: renderSheet(result.group), problems: result.problems };
            try {
              await ask(extra, 'parts.stage.reviewing', 'parts.stage.correcting', { step: i, total });
            } catch (error) {
              if (controller.signal.aborted) throw error;
              warning = t('parts.reviewFailed', { message: describe(error) });
              break;
            }
          }
          if (result.kind === 'entity' && options.animations !== 'none') {
            try {
              await animate();
            } catch (error) {
              if (controller.signal.aborted) throw error;
              warning = t('parts.animationFailed', { message: describe(error) });
            }
          }
        }
      } else {
        await paint();
        result = checkedBuild(candidate, pixels);
      }

      const file = await exportModel(result.group, result.clips);
      spec = candidate;
      built = result.cubes || result.triangles;
      photos = references;
      save(SPEC_KEY, spec);
      save(PHOTOS_KEY, photos);
      if (mode === 'modify' || mode === 'animate') notes.value = '';
      progress.textContent = warning;
      if (!warning) modal.hidden = true;
      await onModelGenerated(file, result.bbmodel ? nativeOf(result) : null);
    } catch (error) {
      if (controller.signal.aborted) progress.textContent = t('parts.cancelled');
      else {
        console.error(error);
        progress.textContent = describe(error);
      }
    } finally {
      if (result) disposeModel(result.group);
      clearInterval(timer);
      bar.hidden = true;
      job = null;
      render();
    }
  }

  function setOption(key, value) {
    options[key] = value;
    if (key === 'style') Object.assign(options, STYLE_OPTIONS[value]);
    save(OPTIONS_KEY, options);
    render();
  }

  for (const group of modal.querySelectorAll('[data-option]')) {
    const key = group.dataset.option;
    group.replaceChildren(...CHOICES[key].map((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.value = value;
      button.setAttribute('role', 'radio');
      if (key === 'style') {
        const label = document.createElement('span');
        label.dataset.i18n = `parts.style.${value}`;
        label.textContent = t(label.dataset.i18n);
        const picture = document.createElement('span');
        picture.className = 'pb-style-picture';
        if (value === 'image') picture.innerHTML = imageIcon;
        else picture.style.backgroundImage = `url("${import.meta.env.BASE_URL}styles/${value}.webp")`;
        button.append(picture, label);
      } else if (key === 'triangles') button.textContent = `${Number(value) / 1000}k`;
      else if (/^\d+$/.test(value)) button.textContent = value;
      else {
        button.dataset.i18n = `parts.${key}.${value}`;
        button.textContent = t(button.dataset.i18n);
      }
      button.onclick = () => setOption(key, value);
      return button;
    }));
  }

  trianglesInput.min = MIN_TRIANGLES;
  trianglesInput.max = MAX_TRIANGLES;
  trianglesInput.addEventListener('change', () => {
    const value = Math.round(Number(trianglesInput.value)) || Number(DEFAULTS.triangles);
    trianglesInput.value = Math.min(MAX_TRIANGLES, Math.max(MIN_TRIANGLES, value));
    setOption('triangles', trianglesInput.value);
  });
  notes.addEventListener('input', render);

  const pick = () => { if (!job) fileInput.click(); };
  dropZone.addEventListener('click', pick);
  fileInput.addEventListener('change', () => {
    addImages(fileInput.files);
    fileInput.value = '';
  });
  // Drops inside the window are reference images, not models for the page behind
  for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    modal.addEventListener(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropZone.classList.toggle('over', name === 'dragenter' || name === 'dragover');
      if (name === 'drop') addImages(event.dataTransfer.files);
    });
  }
  window.addEventListener('paste', (event) => {
    if (modal.hidden || !event.clipboardData?.files.length) return;
    event.preventDefault();
    addImages(event.clipboardData.files);
  });

  function close() {
    if (job) job.abort();
    else modal.hidden = true;
  }

  $('parts-open').addEventListener('click', () => {
    modal.hidden = false;
    if (!job) progress.textContent = '';
    checkStatus();
  });
  $('pb-close').addEventListener('click', close);
  $('pb-cancel').addEventListener('click', close);
  // A click outside must not throw away minutes of work
  modal.addEventListener('click', (event) => { if (event.target === modal && !job) close(); });
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !modal.hidden && !job) close(); });
  applyBtn.addEventListener('click', () => run('apply'));
  animateBtn.addEventListener('click', () => run('animate'));
  modifyBtn.addEventListener('click', () => run('modify'));
  generateBtn.addEventListener('click', () => run('new'));

  render();
  return { refreshTranslations: render };
}
