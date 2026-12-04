import './styles/main.css';
import { loadInput, buildExport, writeModel } from './model/converter.js';
import { simplifyMeshes, countTriangles } from './model/mesh-tools.js';
import { imageTools, readImageSize } from './textures/image-tools.js';
import {
  textureOptions, targetSize, sizeSuffix, maxTextureSize,
  processTexture, resetTextureCache, relinkTextures,
} from './textures/optimizer.js';
import { Viewer, meshesToGroup } from './viewer/viewer.js';
import { buildVoxelModel, writeBBModel, voxelPreview, maxDetail, invalidateVoxelCache } from './export/voxel.js';
import { TextureStore } from './editor/texture-store.js';
import { findIslandAtUV } from './editor/uv-islands.js';
import { findPartFromHit, buildPartHighlightGeometry, filterMeshByRemovedParts } from './editor/mesh-parts.js';
import { createDropdown } from './ui/dropdown.js';
import { createColorPicker } from './ui/color-picker.js';
import { createDisplayEditor } from './ui/display-editor.js';
import { createPhotoTo3D } from './ui/photo-to-3d.js';
import { isPage, showPage } from './ui/pages.js';
import { createModelLibrary } from './ui/model-library.js';
import { createGtaEditor } from './ui/gta-editor.js';
import { createPartsBuilder, describeNative } from './ui/parts-builder.js';
import { findModel, getModel, saveModel } from './history.js';
import { openBlockbench } from './parts/bbmodel.js';
import { convertToItem } from './parts/to-item.js';
import { disposeModel, exportModel } from './parts/build.js';
import { buildServerPack } from './parts/minecraft-pack.js';
import { renderThumb } from './parts/render.js';
import { writeMcmeta } from './parts/texture-motion.js';
import { showGithubStars } from './ui/github-stars.js';
import { containsModel, findBlockbench, readFiles, buildZip } from './files.js';
import { t, getLanguage, setLanguage, onLanguageChange, applyTranslations, describeError } from './i18n.js';
import { $, formatInt, formatBytes, download } from './utils.js';

const DRACO_PATH = `${import.meta.env.BASE_URL}draco/`;

// The local Hunyuan3D server is paused, not removed: set this to true to bring its button back
const PHOTO3D_ENABLED = false;

const FORMATS = {
  fbx: { main: 'download.fbx', model: 'download.fbxOnly' },
  obj: { main: 'download.obj', model: 'download.objOnly' },
  glb: { main: 'download.glb', model: null },
  bbmodel: { main: 'download.bbmodel', model: null },
};

const downloadIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const trashIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const restoreIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const ui = {
  fileInput: $('file'),
  pick: $('pick'),
  fileName: $('fname'),
  status: $('status'),
  viewerInfo: $('viewer-info'),
  stats: $('stats'),
  warnings: $('warnings'),
  objects: $('objects'),
  objCount: $('obj-count'),
  objRestoreAll: $('obj-restore-all'),
  textures: $('textures'),
  textureCount: $('tex-count'),
  textureTotal: $('tex-total'),
  modelResult: $('model-result'),
  downloadMain: $('dl-zip'),
  downloadModel: $('dl-model'),
  downloadTextures: $('dl-tex'),
  paintUndo: $('paint-undo'),
  paintReset: $('paint-reset'),
  removeUndo: $('remove-undo'),
  removeRestore: $('remove-restore'),
};

const viewer = new Viewer($('viewer'));
const sizeDropdown = createDropdown($('size-sel'));
const partsBuilder = createPartsBuilder({
  onModelGenerated: (file, native) => load([file], { native }),
});
const library = createModelLibrary({
  onOpen: ({ item, data }) => {
    const name = item.name.replace(/[\\/:*?"<>|]+/g, '_');
    const file = data.json ? new File([data.json], `${name}.bbmodel`) : new File([data.glb], `${name}.glb`);
    return load([file], { saved: { item, data } });
  },
  onRename: partsBuilder.rename,
  onDelete: partsBuilder.forget,
});
const displayEditor = createDisplayEditor({
  getNative: () => state.native,
  getClaude: partsBuilder.claudeModel,
  onSave(display) {
    const { native } = state;
    native.json = JSON.stringify({ ...JSON.parse(native.json), display });
    native.pack ||= Boolean(native.packable && display.thirdperson_righthand?.scale);
    renderFormat();
    return partsBuilder.saveDisplay(native, display);
  },
});
const gtaEditor = createGtaEditor({
  getModel: () => (state.result ? { scene: state.input.scene, name: state.result.baseName } : null),
});
$('photo3d-open').hidden = !PHOTO3D_ENABLED;
const photo3d = PHOTO3D_ENABLED ? createPhotoTo3D({
  onModelGenerated: (file) => load([file]),
}) : null;

const state = {
  input: null,
  result: null,
  format: 'fbx',
  reduce: false,
  ratio: 0.5,
  reduced: null,
  reduction: null,
  thumbnails: [],
  voxelRes: 16,
  voxelDetail: 4,
  voxelPalette: 16,
  voxelCleanup: true,
  voxelModel: null,
  voxelGroup: null,
  // Model designed with cubes: what buildMinecraft returns, see nativeOf. Its .bbmodel is downloaded as is, without voxelizing
  native: null,
  animation: -1,
  mode: 'orbit',
  fillScope: 'part',
  fillTolerance: 48,
  removeScope: 'part',
  paintColor: '#ff3b30',
  removedMeshes: new Set(),
  removedParts: new Set(),
  removedHistory: [],
  hoveredMeshName: '',
  lastPaintedImage: null,
  voxelsDirty: false,
};

const textureStore = new TextureStore({
  onImageCommitted: (image) => {
    resetTextureCache();
    invalidateVoxelCache(image);
    state.lastPaintedImage = image;
    if (image.thumbEl) {
      const url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
      state.thumbnails.push(url);
      image.thumbEl.src = url;
    }
    if (image.editedDotEl) image.editedDotEl.hidden = !image.edited;
    viewer.syncUnlitMaterials();
    updateTextureEstimates();
    updatePaintHistoryButtons();
    if (state.format === 'bbmodel') {
      if (state.mode === 'orbit') updateVoxels();
      else state.voxelsDirty = true;
    }
  },
});

let modelJob = 0;
let estimateJob = 0;
let estimateTimer = 0;
let ratioTimer = 0;
let voxelJob = 0;
let voxelTimer = 0;

function setStatus(key) {
  ui.status.hidden = !key;
  ui.status.textContent = key ? t(key) : '';
}

function setBusy(busy) {
  for (const button of [ui.downloadMain, ui.downloadModel, ui.downloadTextures]) button.disabled = busy;
}

function showError(error) {
  console.error(error);
  alert(t('error.prefix', { message: describeError(error) }));
}

function getActiveMeshes() {
  if (!state.result) return [];
  return state.result.data.meshes
    .filter((m) => !state.removedMeshes.has(m.id))
    .map((m) => filterMeshByRemovedParts(m, state.removedParts))
    .filter(Boolean);
}

function syncObjectVisibility() {
  if (!state.result) return;
  for (const mesh of state.result.data.meshes) {
    const visible = !state.removedMeshes.has(mesh.id);
    for (const obj of mesh.sourceObjects || []) obj.visible = visible;
  }
}

function updatePaintHistoryButtons() {
  const img = state.lastPaintedImage;
  ui.paintUndo.disabled = !img || !textureStore.canUndo(img);
  ui.paintReset.disabled = !img || !img.edited;
}

function renderViewerInfo() {
  const { result, reduction } = state;
  ui.viewerInfo.hidden = !result;
  if (!result) return;
  if (state.mode === 'remove' && state.hoveredMeshName) {
    ui.viewerInfo.textContent = state.hoveredMeshName;
    return;
  }
  if (state.format === 'bbmodel' && state.native) {
    ui.viewerInfo.textContent = t('viewer.cubes', { count: formatInt(state.native.cubes) });
    return;
  }
  if (state.format === 'bbmodel' && state.mode === 'orbit') {
    ui.viewerInfo.textContent = state.voxelModel ? t('viewer.cubes', { count: formatInt(state.voxelModel.boxes.length) }) : '';
    ui.viewerInfo.hidden = !state.voxelModel;
    return;
  }
  const activeTris = countTriangles(getActiveMeshes());
  ui.viewerInfo.textContent = reduction
    ? t('viewer.optimized', { after: formatInt(reduction.after), before: formatInt(reduction.before) })
    : t('viewer.triangles', { count: formatInt(activeTris) });
}

function renderReduction() {
  const { reduction } = state;
  if (!reduction) return;
  const percent = Math.round((1 - reduction.after / reduction.before) * 100);
  ui.modelResult.innerHTML = t('model.result', {
    before: formatInt(reduction.before),
    after: formatInt(reduction.after),
    percent,
  });
}

function renderStats({ stats }) {
  const active = getActiveMeshes();
  const items = [
    ['stats.meshes', active.length],
    ['stats.triangles', formatInt(countTriangles(active))],
    ['stats.materials', stats.materials],
    ['stats.textures', stats.textures],
  ];
  ui.stats.replaceChildren(...items.map(([label, value]) => {
    const item = document.createElement('div');
    item.innerHTML = `<dd>${value}</dd><dt>${t(label)}</dt>`;
    return item;
  }));
}

function renderObjects() {
  if (!state.result) {
    ui.objects.replaceChildren();
    ui.objCount.textContent = '';
    ui.objRestoreAll.hidden = true;
    ui.removeRestore.hidden = true;
    ui.removeUndo.disabled = true;
    return;
  }
  const meshes = state.result.data.meshes;
  const activeCount = getActiveMeshes().length;
  const anyRemoved = state.removedMeshes.size > 0 || state.removedParts.size > 0;
  ui.objCount.textContent = state.removedMeshes.size ? `${activeCount}/${meshes.length}` : `${meshes.length}`;
  ui.objRestoreAll.hidden = !anyRemoved;
  ui.removeRestore.hidden = !anyRemoved;
  ui.removeUndo.disabled = state.removedHistory.length === 0;
  setBusy(activeCount === 0);

  ui.objects.replaceChildren(...meshes.map((mesh) => {
    const removed = state.removedMeshes.has(mesh.id);
    const row = document.createElement('div');
    row.className = `obj-row${removed ? ' removed' : ''}`;
    const tris = formatInt(mesh.indices.length / 3);
    row.innerHTML = `
      <span class="obj-name" title="${mesh.name}">${mesh.name}</span>
      <span class="obj-tris">${tris}</span>
      <button type="button" class="obj-btn" title="${t(removed ? 'objects.restore' : 'objects.remove')}">${removed ? restoreIcon : trashIcon}</button>
    `;
    row.querySelector('.obj-btn').onclick = () => {
      if (removed) restoreMesh(mesh.id);
      else removeMesh(mesh.id);
    };
    return row;
  }));
}

function afterObjectsChanged() {
  syncObjectVisibility();
  renderObjects();
  renderStats(state.result);
  renderViewerInfo();
  if (state.format === 'bbmodel') state.voxelsDirty = true;
  updateReduction();
}

function removeMesh(meshId) {
  if (!state.result || state.removedMeshes.has(meshId)) return;
  state.removedMeshes.add(meshId);
  state.removedHistory.push({ type: 'mesh', meshId });
  viewer.clearHighlight();
  state.hoveredMeshName = '';
  afterObjectsChanged();
}

function removePart(meshId, partId) {
  const key = `${meshId}:${partId}`;
  if (!state.result || state.removedParts.has(key)) return;
  state.removedParts.add(key);
  state.removedHistory.push({ type: 'part', key });
  viewer.clearHighlight();
  state.hoveredMeshName = '';
  afterObjectsChanged();
}

function restoreMesh(meshId) {
  if (!state.result || !state.removedMeshes.delete(meshId)) return;
  state.removedHistory = state.removedHistory.filter((item) => item.meshId !== meshId);
  afterObjectsChanged();
}

function undoRemove() {
  const last = state.removedHistory.pop();
  if (!last) return;
  if (last.type === 'part') state.removedParts.delete(last.key);
  else state.removedMeshes.delete(last.meshId);
  afterObjectsChanged();
}

function restoreAllMeshes() {
  if (!state.removedMeshes.size && !state.removedParts.size) return;
  state.removedMeshes.clear();
  state.removedParts.clear();
  state.removedHistory = [];
  afterObjectsChanged();
}

function renderAnimations() {
  const clips = state.result ? state.input.animations : [];
  // Other modes and previews work with the rest pose
  const frames = (state.result && state.native?.frames) || null;
  const emitters = (state.result && state.native?.emitters) || [];
  const visible = Boolean(clips.length || frames || emitters.length) && state.mode === 'orbit' && !viewer.preview;
  $('viewer-anim').hidden = !visible;
  const clip = (visible && clips[state.animation]) || null;
  if (clip !== viewer.clip) viewer.play(clip);
  if (Boolean(visible && frames) !== Boolean(viewer.frames)) viewer.playTexture(visible ? frames : null);
  if (Boolean(visible && emitters.length) !== Boolean(viewer.particles)) viewer.playParticles(visible ? emitters : []);
  $('anim-select').hidden = !clips.length;
  $('anim-select').replaceChildren(new Option(t('viewer.rest'), -1, false, state.animation < 0), ...clips.map((item, i) => new Option(item.name || String(i + 1), i, false, i === state.animation)));
  $('anim-play').disabled = !clip && !frames && !emitters.length;
  $('anim-play').textContent = t(viewer.paused ? 'viewer.play' : 'viewer.pause');
}

function renderWarnings(warnings) {
  ui.warnings.replaceChildren(...warnings.map((warning) => {
    const item = document.createElement('li');
    item.textContent = t(warning.key, warning.params);
    return item;
  }));
}

function roleLabel(roles) {
  if (!roles.length) return t('role.unused');
  return roles.map((role) => t(`role.${role}`)).join(', ');
}

function renderTextures({ images }) {
  state.thumbnails.forEach(URL.revokeObjectURL);
  state.thumbnails = [];
  ui.textureCount.textContent = images.length || '';
  ui.textureTotal.textContent = '';

  if (!images.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = t('textures.empty');
    ui.textures.replaceChildren(empty);
    return;
  }

  ui.textures.replaceChildren(...images.map((image) => {
    const url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
    state.thumbnails.push(url);

    const row = document.createElement('div');
    row.className = 'tex';
    row.innerHTML = `
      <div class="thumb"><img loading="lazy" alt=""></div>
      <div class="meta"><div class="name"></div><div class="role"></div><div class="dims"></div></div>
      <button class="dl dl-tex">${downloadIcon}</button>`;
    const imgEl = row.querySelector('img');
    imgEl.src = url;
    image.thumbEl = imgEl;

    const roleEl = row.querySelector('.role');
    roleEl.textContent = image.generated
      ? t('role.materialColor', { hex: image.colorHex })
      : roleLabel(image.roles);
    const dot = document.createElement('span');
    dot.className = 'edited-dot';
    dot.title = t('textures.edited');
    dot.hidden = !image.edited;
    roleEl.append(dot);
    image.editedDotEl = dot;

    image.nameEl = row.querySelector('.name');
    image.dimsEl = row.querySelector('.dims');
    image.nameEl.textContent = image.nameEl.title = image.file;

    const button = row.querySelector('.dl-tex');
    button.title = t('textures.download');
    button.onclick = async () => {
      button.disabled = true;
      try {
        const texture = await processTexture(image);
        download(texture.bytes, texture.file, texture.mime);
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    };
    return row;
  }));
  updateTextureEstimates();
}

function updateTextureEstimates() {
  renderOptSummary();
  if (!state.result) return;
  const job = ++estimateJob;
  const px = (w, h) => (w === h ? `${w} px` : `${w}×${h}`);

  for (const image of state.result.images) {
    const size = targetSize(image);
    if (!size) {
      image.dimsLabel = '';
      image.dimsEl.textContent = formatBytes(image.bytes.length);
      continue;
    }
    const same = size[0] === image.width && size[1] === image.height;
    image.dimsLabel = same
      ? px(image.width, image.height)
      : `${px(image.width, image.height)} → <b>${px(...size)}</b>`;
    image.dimsEl.innerHTML = `${image.dimsLabel} · ${formatBytes(image.bytes.length)}`;
  }

  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(async () => {
    let before = 0;
    let after = 0;
    for (const image of state.result.images) {
      if (job !== estimateJob) return;
      try {
        const texture = await processTexture(image);
        if (job !== estimateJob) return;
        before += image.bytes.length;
        after += texture.bytes.length;
        image.nameEl.textContent = image.nameEl.title = texture.file;
        const prefix = image.dimsLabel ? `${image.dimsLabel} · ` : '';
        image.dimsEl.innerHTML = texture.bytes.length === image.bytes.length
          ? `${prefix}${formatBytes(image.bytes.length)}`
          : `${prefix}${formatBytes(image.bytes.length)} → <b>${formatBytes(texture.bytes.length)}</b>`;
      } catch (error) {
        console.error(error);
      }
    }
    if (before) {
      ui.textureTotal.innerHTML = before === after
        ? formatBytes(before)
        : `${formatBytes(before)} → <b>${formatBytes(after)}</b>`;
    }
  }, 250);
}

async function updateReduction() {
  renderOptSummary();
  const { result } = state;
  if (!result) return;
  const job = ++modelJob;
  $('model-yes').hidden = !state.reduce;

  if (!state.reduce) {
    state.reduced = null;
    state.reduction = null;
    refreshPreview();
    renderViewerInfo();
    updateVoxels();
    return;
  }

  ui.modelResult.textContent = t('model.calculating');
  try {
    const active = getActiveMeshes();
    const beforeTris = countTriangles(active);
    const meshes = await simplifyMeshes(active, state.ratio);
    if (job !== modelJob) return;
    state.reduced = meshes;
    state.reduction = { before: beforeTris, after: countTriangles(meshes) };
    refreshPreview();
    renderReduction();
    renderViewerInfo();
    updateVoxels();
  } catch (error) {
    console.error(error);
    ui.modelResult.textContent = t('model.failed', { message: describeError(error) });
  }
}

function refreshPreview() {
  const { result } = state;
  if (!result) return;
  if (state.format === 'bbmodel' && state.mode === 'orbit' && !state.native) viewer.setPreview(state.voxelGroup);
  else if (state.reduced) viewer.setPreview(meshesToGroup(state.reduced, result.threeMaterials, result.factor));
  else if (state.removedParts.size > 0) viewer.setPreview(meshesToGroup(getActiveMeshes(), result.threeMaterials, result.factor));
  else viewer.setPreview(null);
  renderAnimations();
}

function clearVoxels() {
  voxelJob++;
  state.voxelModel = null;
  state.voxelGroup = null;
  state.voxelsDirty = false;
}

async function updateVoxels() {
  const { result } = state;
  if (!result || state.format !== 'bbmodel' || state.native) return;
  const job = ++voxelJob;
  $('voxel-result').textContent = t('model.calculating');
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (job !== voxelJob) return;
  try {
    const model = await buildVoxelModel(result, state.reduced || getActiveMeshes(), {
      resolution: state.voxelRes,
      detail: state.voxelDetail,
      palette: state.voxelPalette,
      cleanup: state.voxelCleanup,
    });
    if (job !== voxelJob || !model) return;
    state.voxelModel = model;
    state.voxelGroup = voxelPreview(model, result.factor);
    state.voxelsDirty = false;
    $('voxel-result').innerHTML = t('voxel.result', {
      count: formatInt(model.boxes.length),
      width: model.width,
      height: model.height,
    });
    refreshPreview();
    renderViewerInfo();
  } catch (error) {
    console.error(error);
    $('voxel-result').textContent = t('model.failed', { message: describeError(error) });
  }
}

function showLoadedLayout() {
  $('empty').hidden = true;
  $('viewer-tools').hidden = false;
  $('left-panel').hidden = false;
  $('right-panel').hidden = false;
  $('work').classList.add('has-model');
  viewer.resize();
}

function setTab(name) {
  for (const button of $('panel-tabs').querySelectorAll('button')) {
    const on = button.dataset.tab === name;
    button.classList.toggle('on', on);
    button.setAttribute('aria-selected', on);
    $(`pane-${button.dataset.tab}`).hidden = !on;
  }
}

// The options of the other tab that change what is downloaded
function renderOptSummary() {
  const size = textureOptions.mode === 'exact' ? `${textureOptions.width} × ${textureOptions.height}` : textureOptions.max;
  $('opt-summary').hidden = state.format === 'bbmodel';
  $('opt-summary-text').textContent = [
    textureOptions.optimize ? t(textureOptions.mode === 'exact' ? 'optimize.exact' : 'optimize.max', { size }) : t('optimize.original'),
    ...(state.reduce ? [t('optimize.polygons', { percent: Math.round(state.ratio * 100) })] : []),
  ].join(' · ');
}

function setMode(mode) {
  state.mode = mode;
  for (const btn of $('mode-tabs').querySelectorAll('button')) {
    btn.classList.toggle('on', btn.dataset.mode === mode);
  }
  $('paint-bar').hidden = mode !== 'paint';
  $('remove-bar').hidden = mode !== 'remove';
  viewer.clearHighlight();
  viewer.setControlsEnabled(true);
  state.hoveredMeshName = '';
  $('viewer').style.cursor = mode === 'paint' || mode === 'remove' ? 'pointer' : '';
  refreshPreview();
  if (mode === 'orbit' && state.format === 'bbmodel' && state.voxelsDirty) updateVoxels();
  renderViewerInfo();
}

// Opens a .bbmodel, and keeps it in the list of models if it is new
async function openNative(file, files, saved) {
  const opened = await openBlockbench(file, files);
  const info = describeNative(opened.native);
  try {
    saved ||= await findModel(info.hash);
    if (!saved) {
      const name = file.name.split('/').pop().replace(/\.bbmodel$/i, '');
      const id = await saveModel({ name, ...info, opened: true, thumb: renderThumb(opened.group) }, { json: opened.native.json });
      saved = await getModel(id);
    }
  } catch (error) {
    // It can be used without being in the list
    console.error(error);
  }
  return { opened, saved };
}

// native: the model was just built by partsBuilder. saved: it comes from the list of models
async function load(list, { native = null, saved = null } = {}) {
  let several = false;
  // Blockbench was chosen by the previous model, not by the person
  if (state.native && !native && state.format === 'bbmodel') state.format = 'fbx';
  state.native = native;
  if (native) state.format = 'bbmodel';
  renderFormat();
  showLoadedLayout();
  setTab('export');
  ui.fileName.textContent = '…';
  viewer.resize();
  setBusy(true);

  try {
    setStatus('status.reading');
    let files = await readFiles(list);
    const [blockbench, ...others] = native ? [] : findBlockbench(files);
    const warnings = [];
    if (blockbench) {
      for (const other of others) disposeModel((await openNative(other, files)).opened.group);
      several = others.length > 0;
      const result = await openNative(blockbench, files, saved);
      const { opened } = result;
      partsBuilder.setCurrent(result.saved?.item.id || null, result.saved?.data || {}, opened.recipe, result.saved?.item || { count: opened.native.cubes });
      files = await readFiles([await exportModel(opened.group, opened.clips)]);
      disposeModel(opened.group);
      warnings.push(...opened.warnings);
      native = opened.native;
      state.native = native;
      state.format = 'bbmodel';
      renderFormat();
    } else if (saved) partsBuilder.setCurrent(saved.item.id, saved.data, null, saved.item);
    state.input?.dispose?.();
    textureStore.reset();
    state.removedMeshes.clear();
    state.removedParts.clear();
    state.removedHistory = [];
    state.lastPaintedImage = null;
    state.hoveredMeshName = '';
    setMode('orbit');
    updatePaintHistoryButtons();

    state.input = await loadInput(files, { dracoPath: DRACO_PATH, onStatus: setStatus });
    ui.fileName.textContent = (blockbench?.name || state.input.mainName).split('/').pop();
    ui.fileName.title = ui.fileName.textContent;

    state.result = await buildExport(state.input, { imageTools, onStatus: setStatus });
    state.reduction = null;
    state.reduced = null;
    clearVoxels();
    resetTextureCache();
    await Promise.all(state.result.images.map(readImageSize));

    if (native) for (const warning of state.result.warnings) if (warning.key === 'warn.animations') warning.key = 'warn.nativeAnimations';
    if (native) state.result.warnings = state.result.warnings.filter((warning) => warning.key !== 'warn.skinned');
    if (native?.frames) state.result.warnings.push({ key: 'warn.textureMotion', params: { count: native.frames.count } });
    if (native?.emitters.length) state.result.warnings.push({ key: 'warn.particles', params: { count: native.emitters.length } });
    state.result.warnings.push(...warnings);
    viewer.show(state.input.scene);
    renderStats(state.result);
    renderObjects();
    renderWarnings(state.result.warnings);
    renderTextures(state.result);
    await updateReduction();
    state.animation = 0;
    viewer.paused = false;
    renderAnimations();
    setBusy(getActiveMeshes().length === 0);
    if (several) library.open();
  } catch (error) {
    console.error(error);
    state.result = null;
    state.reduction = null;
    renderViewerInfo();
    renderObjects();
    ui.stats.replaceChildren();
    ui.textures.replaceChildren();
    ui.textureCount.textContent = '';
    renderWarnings([{ key: 'error.prefix', params: { message: describeError(error) } }]);
  } finally {
    setStatus('');
  }
}

async function processTextures(result) {
  if (textureOptions.optimize) setStatus('status.optimizingTextures');
  const textures = [];
  for (const image of result.images) {
    const texture = await processTexture(image);
    textures.push({ ...texture, from: image.file, to: texture.file });
  }
  return textures;
}

function modelFiles(result, textures) {
  if (state.reduced) setStatus('status.writingOptimized');
  const active = getActiveMeshes();
  const output = state.reduced || state.removedMeshes.size > 0 || state.removedParts.size > 0
    ? writeModel(result.data, state.reduced || active, result.baseName)
    : result;
  if (state.format === 'obj') {
    return [
      [`${result.baseName}.obj`, output.obj],
      [`${result.baseName}.mtl`, relinkTextures(output.mtl, textures, false)],
    ];
  }
  return [[`${result.baseName}.fbx`, relinkTextures(output.fbx, textures, true)]];
}

function fileSuffix() {
  const reduction = state.reduced ? `_${Math.round(state.ratio * 100)}pct` : '';
  const textures = textureOptions.optimize ? `_optimized${sizeSuffix()}` : '';
  return reduction + textures;
}

async function run(task) {
  if (!state.result) return;
  setBusy(true);
  try {
    await task(state.result);
  } catch (error) {
    resetTextureCache();
    showError(error);
  } finally {
    setStatus('');
    setBusy(false);
  }
}

async function downloadAll(result) {
  if (state.format === 'bbmodel' && state.native) {
    download(state.native.json, `${result.baseName}.bbmodel`, 'application/json');
    return;
  }
  if (state.format === 'bbmodel') {
    if (!state.voxelModel) await updateVoxels();
    if (!state.voxelModel) return;
    setStatus('status.creatingBBModel');
    const json = await writeBBModel(state.voxelModel, result.baseName);
    download(json, `${result.baseName}_voxel${state.voxelRes}.bbmodel`, 'application/json');
    return;
  }
  if (state.format === 'glb') {
    setStatus('status.creatingGlb');
    const glb = await viewer.exportGLB({
      name: result.baseName,
      scale: state.input.unitToCm / 100,
      animations: state.input.animations,
      maxTextureSize: maxTextureSize(),
    });
    download(glb, `${result.baseName}${fileSuffix()}.glb`, 'model/gltf-binary');
    return;
  }

  const textures = await processTextures(result);
  setStatus('status.creatingZip');
  const entries = [
    ...modelFiles(result, textures),
    ...textures.map((texture) => [`textures/${texture.file}`, texture.bytes]),
  ];
  download(await buildZip(entries, result.baseName), `${result.baseName}_${state.format}${fileSuffix()}.zip`);
}

async function downloadModel(result) {
  if (state.format === 'bbmodel') {
    setStatus('status.creatingZip');
    const { id, entries } = await buildServerPack([{ name: result.baseName, native: state.native }], getLanguage());
    download(await buildZip(entries, id), `${id}.zip`);
    return;
  }
  const textures = await processTextures(result);
  const files = modelFiles(result, textures);
  if (files.length === 1) {
    download(files[0][1], files[0][0], 'application/octet-stream');
    return;
  }
  download(await buildZip(files), `${result.baseName}_obj.zip`);
}

async function downloadTextures(result) {
  const textures = await processTextures(result);
  setStatus('status.creatingZip');
  const entries = textures.map((texture) => [texture.file, texture.bytes]);
  if (state.native?.frames) {
    const { frames } = state.native;
    const blob = await new Promise((resolve) => { frames.canvas.toBlob(resolve, 'image/png'); });
    const name = `animated/${result.baseName.toLowerCase()}.png`;
    entries.push([name, new Uint8Array(await blob.arrayBuffer())], [`${name}.mcmeta`, new TextEncoder().encode(writeMcmeta(frames))]);
  }
  download(await buildZip(entries), `${result.baseName}_textures${fileSuffix()}.zip`);
}

function renderFormat() {
  const { main } = FORMATS[state.format];
  const model = state.format === 'bbmodel' && state.native?.pack ? 'download.serverPack' : FORMATS[state.format].model;
  for (const button of $('out-fmt').querySelectorAll('button')) {
    button.classList.toggle('on', button.dataset.f === state.format);
  }
  ui.downloadMain.textContent = t(main);
  ui.downloadModel.textContent = model ? t(model) : '';
  ui.downloadModel.hidden = !model;
  $('voxel-opts').hidden = state.format !== 'bbmodel' || Boolean(state.native);
  $('native-info').hidden = state.format !== 'bbmodel' || !state.native;
  $('native-edit-group').hidden = !state.native || !partsBuilder.canEdit();
  const entity = state.native?.kind === 'entity';
  $('hold-group').hidden = !state.native;
  $('hold-open').hidden = entity;
  $('hold-convert').hidden = !entity || Boolean(state.native.meshes);
  $('hold-why').hidden = !entity;
  if (entity) $('hold-why').textContent = t(state.native.meshes ? 'hold.meshes' : 'hold.convertHint');
  renderOptSummary();
  if (state.native) $('native-info').innerHTML = t('voxel.native', { count: formatInt(state.native.cubes) });
}

function renderLanguage() {
  for (const button of $('lang').querySelectorAll('button')) {
    button.classList.toggle('on', button.dataset.lang === getLanguage());
  }
}

function applyTextureOptions() {
  const size = $('size-sel').value;
  textureOptions.optimize = $('tex-toggle').checked;
  textureOptions.mode = size === 'exact' ? 'exact' : 'pow2';
  if (size !== 'exact') textureOptions.max = Number(size);
  $('opt-yes').hidden = !textureOptions.optimize;
  $('exact-opts').hidden = size !== 'exact';
  updateTextureEstimates();
}

function acceptFiles(files) {
  if (containsModel(files)) {
    showPage();
    load([...files]);
  } else alert(t('error.noModelSelected'));
}

async function loadFromUrl(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop()) || 'model.glb';
    load([new File([await response.blob()], name)]);
  } catch (error) {
    alert(t('error.loadUrl', { url, message: describeError(error) }));
  }
}

const clampPixels = (value) => Math.max(1, Math.min(8192, Math.round(Number(value)) || 512));

$('fit').onclick = () => viewer.fit();
$('anim-select').onchange = (event) => {
  state.animation = Number(event.target.value);
  viewer.paused = false;
  renderAnimations();
};
$('anim-play').onclick = () => {
  viewer.paused = !viewer.paused;
  renderAnimations();
};
$('wire').onchange = (event) => viewer.setWireframe(event.target.checked);

const lightSelect = $('light-mode');
const shadowsCheck = $('shadows');
const shadowsWrap = $('shadows-wrap');

function syncShadowToggleVisibility() {
  const noShadows = lightSelect.value === 'unlit' || lightSelect.value === 'soft';
  shadowsWrap.hidden = noShadows;
}

try {
  const savedLight = localStorage.getItem('atr-viewer-light');
  if (savedLight) lightSelect.value = savedLight;
  const savedShadows = localStorage.getItem('atr-viewer-shadows');
  if (savedShadows !== null) shadowsCheck.checked = savedShadows === 'true';
} catch {}

viewer.setLighting(lightSelect.value);
viewer.setShadows(shadowsCheck.checked);
syncShadowToggleVisibility();

lightSelect.onchange = () => {
  viewer.setLighting(lightSelect.value);
  syncShadowToggleVisibility();
  try { localStorage.setItem('atr-viewer-light', lightSelect.value); } catch {}
};

shadowsCheck.onchange = () => {
  viewer.setShadows(shadowsCheck.checked);
  try { localStorage.setItem('atr-viewer-shadows', String(shadowsCheck.checked)); } catch {}
};

$('model-toggle').onchange = (event) => {
  state.reduce = event.target.checked;
  updateReduction();
};
$('ratio').oninput = (event) => {
  state.ratio = Number(event.target.value) / 100;
  $('ratio-val').textContent = `${event.target.value}%`;
  clearTimeout(ratioTimer);
  ratioTimer = setTimeout(updateReduction, 200);
};

$('voxel-res').oninput = (event) => {
  state.voxelRes = Number(event.target.value);
  $('voxel-res-val').textContent = event.target.value;
  renderVoxelDetail();
  clearTimeout(voxelTimer);
  voxelTimer = setTimeout(updateVoxels, 250);
};

function renderVoxelDetail() {
  const limit = maxDetail(state.voxelRes);
  for (const button of $('voxel-detail').querySelectorAll('button')) {
    const value = Number(button.dataset.px);
    button.disabled = value > limit;
    button.classList.toggle('on', value === Math.min(state.voxelDetail, limit));
  }
}

for (const button of $('voxel-detail').querySelectorAll('button')) {
  button.onclick = () => {
    state.voxelDetail = Number(button.dataset.px);
    renderVoxelDetail();
    updateVoxels();
  };
}
renderVoxelDetail();

for (const button of $('voxel-palette').querySelectorAll('button')) {
  button.onclick = () => {
    state.voxelPalette = Number(button.dataset.colors);
    for (const other of $('voxel-palette').querySelectorAll('button')) other.classList.toggle('on', other === button);
    updateVoxels();
  };
}
$('voxel-cleanup').onchange = (event) => {
  state.voxelCleanup = event.target.checked;
  updateVoxels();
};

$('tex-toggle').onchange = applyTextureOptions;
$('size-sel').onchange = applyTextureOptions;
$('exact-w').oninput = (event) => {
  textureOptions.width = clampPixels(event.target.value);
  updateTextureEstimates();
};
$('exact-h').oninput = (event) => {
  textureOptions.height = clampPixels(event.target.value);
  updateTextureEstimates();
};

for (const button of $('out-fmt').querySelectorAll('button')) {
  button.onclick = () => {
    state.format = button.dataset.f;
    renderFormat();
    if (state.format === 'bbmodel' && !state.voxelModel && !state.native) updateVoxels();
    else refreshPreview();
    renderViewerInfo();
  };
}

for (const button of $('lang').querySelectorAll('button')) {
  button.onclick = () => setLanguage(button.dataset.lang);
}

$('native-edit').onclick = partsBuilder.open;
for (const button of $('panel-tabs').querySelectorAll('button')) button.onclick = () => setTab(button.dataset.tab);
$('opt-change').onclick = () => setTab('optimize');
$('start-file').onclick = () => ui.fileInput.click();
$('start-create').onclick = partsBuilder.open;
$('start-library').onclick = library.open;
// Opens a Java copy, which is another model of the list, and then its places
$('hold-convert').onclick = () => run(async (result) => {
  const name = `${result.baseName}_item`;
  const json = await convertToItem(state.native.json, name);
  await load([new File([json], `${name}.bbmodel`)]);
  if (state.native && state.result) $('hold-open').click();
});
$('menu-file').onclick = () => ui.fileInput.click();
ui.downloadMain.onclick = () => run(downloadAll);
ui.downloadModel.onclick = () => run(downloadModel);
ui.downloadTextures.onclick = () => run(downloadTextures);

ui.pick.onclick = () => ui.fileInput.click();
ui.fileInput.onchange = () => {
  if (ui.fileInput.files.length) acceptFiles(ui.fileInput.files);
  ui.fileInput.value = '';
};

let dragDepth = 0;
addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragDepth++;
  document.body.classList.add('dragging');
});
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  if (gtaEditor.drop(event.dataTransfer)) return;
  if (event.dataTransfer.files.length) acceptFiles(event.dataTransfer.files);
});

onLanguageChange(() => {
  renderLanguage();
  renderFormat();
  sizeDropdown.render();
  partsBuilder.refreshTranslations();
  library.refreshTranslations();
  displayEditor.refreshTranslations();
  gtaEditor.refreshTranslations();
  photo3d?.refreshTranslations();
  renderViewerInfo();
  renderReduction();
  renderAnimations();
  if (state.result) {
    renderStats(state.result);
    renderObjects();
    renderWarnings(state.result.warnings);
    renderTextures(state.result);
  }
});

// ---- 3D Color Fill & Remove Mode Wiring ----

for (const btn of $('mode-tabs').querySelectorAll('button')) {
  btn.onclick = () => setMode(btn.dataset.mode);
}

for (const btn of $('fill-scope').querySelectorAll('button')) {
  btn.onclick = () => {
    state.fillScope = btn.dataset.scope;
    for (const other of $('fill-scope').querySelectorAll('button')) {
      other.classList.toggle('on', other === btn);
    }
    $('fill-tol-row').hidden = state.fillScope !== 'part';
  };
}

$('fill-tol').oninput = (e) => {
  state.fillTolerance = Number(e.target.value);
  $('fill-tol-val').textContent = e.target.value;
};

for (const btn of $('remove-scope').querySelectorAll('button')) {
  btn.onclick = () => {
    state.removeScope = btn.dataset.scope;
    for (const other of $('remove-scope').querySelectorAll('button')) {
      other.classList.toggle('on', other === btn);
    }
    viewer.clearHighlight();
  };
}

const paintColorPicker = createColorPicker($('paint-color'), {
  value: state.paintColor,
  onChange: (hex) => setBrushColorUI(hex),
});

function setBrushColorUI(hex) {
  state.paintColor = hex;
  paintColorPicker.setValue(hex);
  $('paint-color-hex').textContent = hex.toUpperCase();
}

for (const swatch of $('paint-bar').querySelectorAll('.swatch')) {
  swatch.onclick = () => setBrushColorUI(swatch.dataset.color);
}

ui.paintUndo.onclick = async () => {
  if (!state.lastPaintedImage) return;
  await textureStore.undo(state.lastPaintedImage);
  updatePaintHistoryButtons();
};

ui.paintReset.onclick = async () => {
  if (!state.lastPaintedImage) return;
  await textureStore.resetOriginal(state.lastPaintedImage);
  updatePaintHistoryButtons();
};

ui.objRestoreAll.onclick = restoreAllMeshes;
ui.removeRestore.onclick = restoreAllMeshes;
ui.removeUndo.onclick = undoRemove;

const canvasEl = $('viewer');
let pointerDownPos = null;

async function handleColorClick(clientX, clientY) {
  const hit = viewer.raycast(clientX, clientY);
  if (!hit) return;

  const threeMat = textureStore.getMaterialFromHit(hit);
  const { image, created } = await textureStore.ensurePaintableMaterial(state.result, threeMat, hit.object);
  if (created) {
    renderStats(state.result);
    renderTextures(state.result);
  }
  state.lastPaintedImage = image;
  textureStore.pushUndo(image);

  if (state.fillScope === 'part' && hit.uv) {
    const islands = textureStore.getIslands(image, state.result);
    const island = findIslandAtUV(islands, hit.uv.x, hit.uv.y);
    await textureStore.fillRegion(image, hit.uv, island, state.paintColor, state.fillTolerance);
    return;
  }
  await textureStore.fillSolid(image, state.paintColor);
}

canvasEl.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary) {
    // A second finger means pinch/pan, not a tap.
    pointerDownPos = null;
    return;
  }
  if (!state.result || e.button !== 0) return;
  if (state.mode === 'paint' || state.mode === 'remove') {
    pointerDownPos = { x: e.clientX, y: e.clientY };
  }
});

canvasEl.addEventListener('pointermove', (e) => {
  if (!state.result || state.mode !== 'remove') return;
  const hit = viewer.raycast(e.clientX, e.clientY);
  const meshId = hit?.object?.userData?.meshId ?? null;
  const mesh = meshId ? state.result.data.meshes.find((m) => m.id === meshId) : null;

  if (state.removeScope === 'part' && mesh) {
    const partId = findPartFromHit(hit, mesh, state.result.factor);
    if (partId != null) {
      viewer.setHighlightGeometry(buildPartHighlightGeometry(mesh, partId, state.result.factor), `${mesh.id}:${partId}`);
      state.hoveredMeshName = mesh.name;
    } else {
      viewer.clearHighlight();
      state.hoveredMeshName = '';
    }
  } else {
    viewer.setHighlight(meshId);
    state.hoveredMeshName = mesh ? mesh.name : '';
  }
  renderViewerInfo();
});

window.addEventListener('pointerup', async (e) => {
  if (!pointerDownPos || !e.isPrimary || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;
  if (moved >= (e.pointerType === 'touch' ? 10 : 5) || !state.result) return;

  if (state.mode === 'remove') {
    const hit = viewer.raycast(e.clientX, e.clientY);
    const meshId = hit?.object?.userData?.meshId;
    if (!meshId) return;
    if (state.removeScope === 'part') {
      const mesh = state.result.data.meshes.find((m) => m.id === meshId);
      const partId = mesh ? findPartFromHit(hit, mesh, state.result.factor) : null;
      if (partId != null) removePart(mesh.id, partId);
    } else {
      removeMesh(meshId);
    }
  } else if (state.mode === 'paint') {
    await handleColorClick(e.clientX, e.clientY);
  }
});

window.addEventListener('pointercancel', () => { pointerDownPos = null; });

canvasEl.addEventListener('pointerleave', () => {
  if (state.mode === 'remove') {
    viewer.clearHighlight();
    state.hoveredMeshName = '';
    renderViewerInfo();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || !isPage('work') || e.target.matches('input, select, textarea')) return;
  if (e.key === 'Escape' && state.mode !== 'orbit') {
    setMode('orbit');
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    if (state.mode === 'paint' && state.lastPaintedImage) {
      e.preventDefault();
      ui.paintUndo.click();
    } else if (state.mode === 'remove') {
      e.preventDefault();
      undoRemove();
    }
  }
});

applyTranslations();
sizeDropdown.render();
renderLanguage();
renderFormat();
applyTextureOptions();
showGithubStars('ATR-APPS/ATR-MODELFBX-APP', { badge: $('gh-stars'), counter: $('gh-count') });

const source = new URLSearchParams(location.search).get('src');
if (source) loadFromUrl(source);
