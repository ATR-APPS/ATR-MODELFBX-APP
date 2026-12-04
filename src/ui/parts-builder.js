import { ClaudeError, askClaude as askText, checkClaude, wasConnected } from '../claude.js';
import { contentHash, getModel, saveModel } from '../history.js';
import { t } from '../i18n.js';
import { $, formatInt } from '../utils.js';
import { createConnect } from './connect-claude.js';
import { lockPage, showPage } from './pages.js';
import { openBlockbench } from '../parts/bbmodel.js';
import { arrangeDisplay } from '../parts/arrange.js';
import { buildModel, disposeModel, exportModel, parseSpec } from '../parts/build.js';
import { applyChanges, describeImported, parseChanges } from '../parts/imported.js';
import { buildMinecraft, isMinecraft } from '../parts/minecraft.js';
import { parseExtras } from '../parts/particles.js';
import { renderPoses, renderSheet, renderThumb } from '../parts/render.js';
import { loadSources } from '../parts/skins.js';

// Where the last model was kept before the list of models, and still is when the browser cannot save that list
const SPEC_KEY = 'atr-parts-spec';
const PHOTOS_KEY = 'atr-parts-photos';
const CURRENT_KEY = 'atr-parts-current';
const OPTIONS_KEY = 'atr-parts-options';
const MAX_IMAGES = 6;
const MAX_IMAGE_SIDE = 1568;
const MIN_TRIANGLES = 300;
const MAX_TRIANGLES = 100000;
const imageIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l4.5-4.5L12 15l3-3 5 5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="15.5" cy="9" r="1.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';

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
  placing: ['auto', 'claude'],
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
const DEFAULTS = { triangles: '5000', textureSize: '1024', style: 'image', texture: 'flat', shading: 'auto', kind: 'auto', cubes: '60', pixels: '16', animations: 'basic', motion: 'on', particles: 'on', placing: 'claude', model: 'opus', reviews: '1' };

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

const ANIMATION_SETS = { basic: ['idle', 'walk'], full: ['idle', 'walk', 'attack', 'hurt', 'death'] };
// Changes of an imported model need room for a few new cubes
const EXTRA_CUBES = 40;

const isSpec = (value) => Array.isArray(value?.cubes || value?.parts) && Array.isArray(value?.materials);

// What the list of models shows
export const describeNative = (native) => ({
  kind: native.kind,
  count: native.cubes,
  animations: native.animations.length,
  particles: native.emitters.length,
  moving: Boolean(native.frames),
  pack: native.pack,
  hash: contentHash(native.json),
});

const nativeOf = ({ bbmodel, pack, kind, cubes, frames, emitters, animations, box, packable }) => ({ json: bbmodel, pack, packable, kind, cubes, frames, emitters, animations, box });

export function createPartsBuilder({ onModelGenerated }) {
  const page = $('pb-page');
  const dropZone = $('pb-drop');
  const fileInput = $('pb-file');
  const thumbs = $('pb-thumbs');
  const notes = $('pb-notes');
  const trianglesInput = $('pb-triangles');
  const status = $('pb-status');
  const current = $('pb-current');
  const progress = $('pb-progress');
  const bar = $('pb-bar');
  const applyBtn = $('pb-apply');
  const modifyBtn = $('pb-modify');
  const animateBtn = $('pb-animate');
  const generateBtn = $('pb-generate');
  const connectBtn = $('pb-connect');

  const options = { ...DEFAULTS };
  const useOptions = (values) => {
    for (const key of Object.keys(DEFAULTS)) {
      if (CHOICES[key].includes(values?.[key]) || (key === 'triangles' && Number(values?.[key]) >= MIN_TRIANGLES)) options[key] = values[key];
    }
  };
  useOptions(read(OPTIONS_KEY));

  let images = [];
  let spec = read(SPEC_KEY);
  if (!isSpec(spec)) spec = null;
  // Its place in the list of models
  let currentId = null;
  // The open model cannot be described with cubes, so Claude cannot change it
  let fixed = false;
  // References of the current model: its textures can contain pieces of them
  let photos = (spec && read(PHOTOS_KEY)) || [];
  let built = 0;
  let available = null;
  let connection = null;
  let job = null;
  let saving = Promise.resolve();

  const buildOptions = () => ({
    triangles: Number(options.triangles),
    textureSize: Number(options.textureSize),
    detailed: options.texture === 'detailed',
    shading: options.shading,
  });

  const isMob = () => isMinecraft(spec) && (options.kind === 'auto' || spec.imported ? spec.kind === 'entity' : options.kind === 'entity');

  function render() {
    const busy = Boolean(job);
    for (const group of page.querySelectorAll('[data-option]')) {
      for (const button of group.children) {
        const on = button.dataset.value === options[group.dataset.option];
        button.classList.toggle('on', on);
        button.setAttribute('aria-checked', String(on));
        button.disabled = busy;
      }
    }
    for (const row of page.querySelectorAll('[data-for]')) row.hidden = (row.dataset.for === 'minecraft') !== (options.style === 'minecraft');
    $('pb-animations').hidden = options.style !== 'minecraft' || ['item', 'block'].includes(options.kind);
    $('pb-placing').hidden = options.style !== 'minecraft' || options.kind === 'entity';
    if (document.activeElement !== trianglesInput) trianglesInput.value = options.triangles;
    trianglesInput.disabled = notes.disabled = busy;
    dropZone.classList.toggle('disabled', busy);

    modifyBtn.hidden = !spec;
    applyBtn.hidden = !spec || Boolean(spec.imported);
    applyBtn.disabled = busy;
    animateBtn.hidden = !isMinecraft(spec);
    animateBtn.disabled = busy || !available;
    modifyBtn.disabled = busy || !available || !notes.value.trim();
    $('pb-cancel').hidden = !busy;
    generateBtn.disabled = busy || !available || (!images.length && !notes.value.trim());

    current.hidden = !spec && !fixed;
    if (fixed) current.textContent = t('parts.fixed');
    if (spec) {
      const name = String(spec.name || 'model');
      if (isMinecraft(spec)) {
        const lost = (spec.lost || []).map((item) => t(`parts.lost.${item}`)).join(', ');
        current.textContent = t('parts.currentCubes', { name, cubes: built || spec.cubes.length }) + (lost ? ` ${t('parts.lost', { list: lost })}` : '');
      }
      else current.textContent = built
        ? t('parts.currentBuilt', { name, parts: spec.parts.length, triangles: formatInt(built) })
        : t('parts.current', { name, parts: spec.parts.length });
    }

    // Only when there is something to say
    status.hidden = available === true;
    status.classList.toggle('offline', available === false);
    if (available === null) status.textContent = t('parts.checking');
    else status.textContent = t(connection === 'missing' ? 'parts.missing' : 'parts.off');
    connectBtn.hidden = busy || available !== false;
    generateBtn.hidden = !connectBtn.hidden;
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

  // null while it is being checked
  function setStatus(value) {
    connection = value;
    available = value && value === 'ready';
    render();
  }

  async function checkStatus() {
    setStatus(wasConnected() ? await checkClaude() : 'off');
  }

  const connect = createConnect({ onStatus: setStatus });

  async function askClaude(body, signal, onParts, parse = parseSpec) {
    const text = await askText(body, signal, onParts).catch((error) => {
      if (['off', 'missing'].includes(error.code)) setStatus(error.code);
      throw error;
    });
    try {
      return parse(text);
    } catch {
      throw new ClaudeError('answer');
    }
  }

  function describe(error) {
    const known = ['complete', 'missing', 'timeout', 'busy', 'answer', 'closed', 'off'];
    if (known.includes(error.code)) return t(`parts.error.${error.code}`);
    return t('parts.error.other', { message: error.message || error.code || String(error) });
  }

  // Lets the browser show the last message before a heavy synchronous step
  const paint = () => new Promise((resolve) => { setTimeout(resolve, 30); });

  const cubesLimit = (candidate) => (candidate.imported ? Math.max(Number(options.cubes), candidate.cubes.length + EXTRA_CUBES) : Number(options.cubes));
  // The animations of the author are not mistakes to fix
  const ownProblems = (candidate, problems, mine = () => false) => (candidate.imported
    ? problems.filter((text) => !text.startsWith('animation ') || mine(text.slice(10).split(/[:,]/)[0]))
    : problems);
  const textOf = (candidate) => {
    if (candidate.imported) return describeImported(candidate);
    // Its places in the game are not part of the shape
    const { display, displayKind, ...rest } = candidate;
    return rest;
  };

  function checkedBuild(candidate, pixels) {
    const result = isMinecraft(candidate)
      ? candidate.imported ? buildMinecraft(candidate, { kind: 'auto', cubes: cubesLimit(candidate), pixels: candidate.density }) : buildMinecraft(candidate, { kind: options.kind, cubes: Number(options.cubes), pixels: Number(options.pixels), still: options.motion === 'off', particles: options.particles === 'on' })
      : buildModel(candidate, { ...buildOptions(), photos: pixels });
    if (!result.triangles) throw new ClaudeError('answer');
    return result;
  }

  // Adds the current model to the list, or updates it
  async function keep(result, native, file, id) {
    const item = {
      name: String(spec.name || 'model'),
      ...(native ? describeNative(native) : { kind: 'mesh', count: result.triangles, animations: 0, particles: 0, moving: false, pack: false, hash: '' }),
      opened: false,
      thumb: renderThumb(result.group),
    };
    try {
      currentId = await saveModel(item, { spec, photos, options: { ...options }, ...(native ? { json: native.json } : { glb: file }) }, id || undefined);
      localStorage.setItem(CURRENT_KEY, currentId);
      localStorage.removeItem(SPEC_KEY);
      localStorage.removeItem(PHOTOS_KEY);
    } catch (error) {
      console.error(error);
      currentId = null;
      save(SPEC_KEY, spec);
      save(PHOTOS_KEY, photos);
    }
  }

  // The model that was just opened is the one that Animate and Modify change.
  // data: what history.js keeps; recipe: the one of its file, if it was not made here
  function setCurrent(id, data, recipe, { name, count = 0 } = {}) {
    if (job) return;
    spec = isSpec(data.spec) ? data.spec : recipe && { ...recipe, name: name || recipe.name };
    fixed = !spec;
    photos = data.photos || [];
    currentId = id;
    built = count;
    if (data.options) useOptions(data.options);
    else if (spec) options.style = 'minecraft';
    save(OPTIONS_KEY, options);
    if (id) localStorage.setItem(CURRENT_KEY, id);
    localStorage.removeItem(SPEC_KEY);
    localStorage.removeItem(PHOTOS_KEY);
    render();
  }

  // Continues with the last model. The one saved by older versions goes to the list first
  async function restore() {
    const old = spec;
    if (old) {
      const pixels = await Promise.all(photos.map(toPixels));
      await loadSources(old);
      const result = checkedBuild(old, pixels);
      try {
        const file = await exportModel(result.group, result.clips);
        if (spec === old && !job && !currentId) await keep(result, result.bbmodel ? nativeOf(result) : null, file);
      } finally {
        disposeModel(result.group);
      }
      return;
    }
    const id = localStorage.getItem(CURRENT_KEY);
    const saved = id && await getModel(id);
    if (!saved) return;
    let recipe = null;
    if (!saved.data.spec && saved.data.json) {
      const opened = await openBlockbench({ name: `${saved.item.name}.bbmodel`, bytes: new TextEncoder().encode(saved.data.json) }, []);
      disposeModel(opened.group);
      recipe = opened.recipe;
    }
    if (!spec && !fixed && !currentId) setCurrent(id, saved.data, recipe, saved.item);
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
    lockPage(true);
    render();
    show();

    let result = null;
    let warning = '';
    try {
      let candidate = spec;
      if (mode !== 'new') await loadSources(spec);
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
          const changes = Boolean(extra.spec?.imported);
          let answer = await askClaude({ ...request, ...extra }, controller.signal, (parts) => setStage(writing, { ...params, parts }), changes ? (text) => applyChanges(spec, parseChanges(text)) : parseSpec);
          // A change of the cubes keeps the movements, unless it is another model
          for (const field of ['animations', 'textureAnimation', 'particles']) {
            if (!changes && extra.spec?.[field] && !answer[field]) answer = { ...answer, [field]: extra.spec[field] };
          }
          if (!changes) {
            const { display, displayKind, ...rest } = answer;
            answer = mode === 'modify' && extra.spec && spec.display ? { ...rest, display: spec.display, displayKind: spec.displayKind } : rest;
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
          const { imported } = candidate;
          const wanted = ANIMATION_SETS[options.animations] || ANIMATION_SETS.basic;
          const missing = wanted.filter((name) => !(candidate.animations || []).some((item) => item.name.toLowerCase().includes(name)));
          if (imported && !request.notes && !missing.length) throw new ClaudeError('complete');
          const base = { task: 'animate', model: options.model, animations: options.animations, missing, particles: request.particles, notes: request.notes };
          const still = checkedBuild({ ...candidate, animations: undefined }, pixels);
          const sheet = renderSheet(still.group);
          disposeModel(still.group);
          const write = async (extra, stage) => {
            setStage(stage, { parts: 0 });
            const extras = await askClaude({ ...base, render: sheet, ...extra }, controller.signal, (parts) => setStage(stage, { parts }), (text) => (imported ? parseChanges(text) : parseExtras(text, 'animations')));
            setStage('parts.stage.building');
            await paint();
            const answer = imported ? applyChanges(candidate, extras, ['animations', 'removeAnimations', 'particles']) : { ...candidate, ...extras };
            const next = checkedBuild(answer, pixels);
            const added = (extras.animations || []).filter((item) => next.animations.includes(item.name));
            if (imported ? extras.animations?.length && !added.length : !next.clips.length && !(extras.particles && !extras.animations)) {
              disposeModel(next.group);
              throw new ClaudeError('answer');
            }
            if (result) disposeModel(result.group);
            result = next;
            candidate = answer;
            return extras;
          };
          const first = await write({ spec: imported ? textOf(candidate) : { ...candidate, animations: changing ? candidate.animations : undefined } }, 'parts.stage.animating');
          if (options.reviews === '0' || !first.animations?.length) return;
          // Only its own animations are reviewed, not the ones of the author
          const mine = (name) => !imported || first.animations.some((item) => item.name === name);
          try {
            await write({ review: true, spec: { ...textOf(candidate), animations: candidate.animations.filter((item) => mine(item.name)) }, poses: renderPoses(result.group, result.clips.filter((clip) => mine(clip.name))), problems: ownProblems(candidate, result.problems, mine) }, 'parts.stage.animationReview');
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
          const body = { task: 'texture', model: options.model, particles: request.particles, notes: request.notes, spec: textOf(candidate), render: sheet };
          const extras = await askClaude(body, controller.signal, () => {}, (text) => (candidate.imported ? parseChanges(text) : parseExtras(text, 'textureAnimation')));
          setStage('parts.stage.building');
          await paint();
          candidate = candidate.imported ? applyChanges(candidate, extras, ['textureAnimation', 'particles']) : { ...candidate, ...extras };
          result = checkedBuild(candidate, pixels);
          if (!result.frames && !result.emitters.length) throw new ClaudeError('answer');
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
          let extra = { spec: textOf(spec), render: sheet, problems: ownProblems(spec, before.problems), ...(spec.imported ? { kind: spec.kind, pixels: spec.density, cubes: cubesLimit(spec) } : {}) };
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
          if (result.kind !== 'entity' && result.bbmodel && options.placing === 'claude') {
            try {
              const model = JSON.parse(result.bbmodel);
              const placed = await arrangeDisplay({
                group: result.group,
                model,
                kind: result.kind,
                display: model.display,
                notes: '',
                claude: options.model,
                review: options.reviews !== '0',
                ask: (body, parse) => askClaude(body, controller.signal, () => {}, parse),
                onStage: (name) => setStage(`parts.stage.${name}`),
                signal: controller.signal,
              });
              const answer = { ...candidate, display: placed.display, displayKind: result.kind };
              const next = checkedBuild(answer, pixels);
              disposeModel(result.group);
              result = next;
              candidate = answer;
            } catch (error) {
              if (controller.signal.aborted) throw error;
              warning = t('parts.placingFailed', { message: describe(error) });
            }
          }
        }
      } else {
        await paint();
        result = checkedBuild(candidate, pixels);
      }

      const file = await exportModel(result.group, result.clips);
      spec = candidate;
      fixed = false;
      built = result.cubes || result.triangles;
      photos = references;
      const native = result.bbmodel ? nativeOf(result) : null;
      // Other options for the same recipe are not another model
      await keep(result, native, file, mode === 'apply' ? currentId : null);
      if (mode === 'modify' || mode === 'animate') notes.value = '';
      progress.textContent = warning;
      lockPage(false);
      if (!warning) showPage();
      await onModelGenerated(file, native);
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
      lockPage(false);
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

  for (const group of page.querySelectorAll('[data-option]')) {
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
  // Files dropped while this page is open are reference images, not models to open
  for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    document.addEventListener(name, (event) => {
      if (page.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      dropZone.classList.toggle('over', name === 'dragenter' || name === 'dragover');
      if (name === 'drop') addImages(event.dataTransfer.files);
    });
  }
  window.addEventListener('paste', (event) => {
    if (page.hidden || !event.clipboardData?.files.length) return;
    event.preventDefault();
    addImages(event.clipboardData.files);
  });

  function open() {
    if (!showPage('create')) return;
    if (!job) progress.textContent = '';
    render();
    checkStatus();
  }
  $('parts-open').addEventListener('click', open);
  $('pb-cancel').addEventListener('click', () => job?.abort());
  connectBtn.addEventListener('click', connect);
  applyBtn.addEventListener('click', () => run('apply'));
  animateBtn.addEventListener('click', () => run('animate'));
  modifyBtn.addEventListener('click', () => run('modify'));
  generateBtn.addEventListener('click', () => run('new'));

  render();
  restore().catch((error) => console.error(error));
  return {
    open,
    setCurrent,
    canEdit: () => Boolean(spec),
    claudeModel: () => options.model,
    // The places of the open model were changed, see display-editor.js
    saveDisplay(native, display) {
      const own = spec && !spec.imported ? { displayKind: native.kind } : {};
      if (spec) {
        spec = { ...spec, display, ...own };
        if (!currentId && localStorage.getItem(SPEC_KEY)) save(SPEC_KEY, spec);
      }
      const id = currentId;
      const { json, pack } = native;
      // One after another, so the last change is the one that stays
      saving = saving.catch(() => {}).then(async () => {
        const saved = id && await getModel(id);
        if (!saved) return;
        const { item, data } = saved;
        await saveModel({ ...item, pack, hash: contentHash(json) }, { ...data, json, ...(data.spec ? { spec: { ...data.spec, display, ...own } } : {}) }, id);
      });
      return saving;
    },
    rename(id, name) {
      if (id !== currentId || !spec) return;
      spec = { ...spec, name };
      render();
    },
    forget(id) {
      if (id !== currentId) return;
      // It can still be changed while the page is open
      currentId = null;
      localStorage.removeItem(CURRENT_KEY);
    },
    refreshTranslations: render,
  };
}
