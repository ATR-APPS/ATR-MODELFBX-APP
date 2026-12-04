import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { describeError, t } from '../i18n.js';
import { loadPed, readPed, savePed } from '../gta/openformats.js';
import { BONES, POSES, Ped, TO_GAME } from '../gta/ped.js';
import { $ } from '../utils.js';
import { onPageChange, showPage } from './pages.js';

// Page to place a prop on a player of GTA V (FiveM), and to get the code that attaches it.
// Values are the ones of AttachEntityToEntity: meters and degrees from the bone, with the turn order 2 (Z, X, Y)

const PARTS = {
  translation: { min: -50, max: 50, limit: 200, step: 0.5, decimals: 1, factor: 100, unit: 'cm' },
  rotation: { min: -180, max: 180, limit: 360, step: 1, decimals: 0, factor: 1, unit: '°' },
  size: { min: 2, max: 150, limit: 500, step: 0.5, decimals: 1, factor: 100, unit: 'cm' },
};
const REACH = [[0, 0], [10, 0], [-10, 0], [0, 10], [0, -10]];
const MAX_UNDO = 100;
const { degToRad, radToDeg, clamp } = THREE.MathUtils;
const round = (value, steps = 10000) => Math.round(value * steps) / steps || 0;
const turnOf = (rotation) => new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation.map(degToRad), 'ZXY'));
const readTurn = (quaternion) => {
  const { x, y, z } = new THREE.Euler().setFromQuaternion(quaternion, 'ZXY');
  return [x, y, z].map((v) => round(radToDeg(v), 100));
};
const axisOf = (matrix, k) => new THREE.Vector3().setFromMatrixColumn(matrix, k).normalize();
const modelName = (name) => name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prop';
const onBody = (target) => ['head', 'back'].includes(target);

// getModel: { scene, name } of the open model
export function createGtaEditor({ getModel }) {
  const page = $('gta-page');
  const frame = $('gta-view');
  const canvas = $('gta-canvas');
  const status = $('gta-status');
  const raycaster = new THREE.Raycaster();
  const fields = {};

  let renderer = null;
  let scene = null;
  let camera = null;
  let orbit = null;
  let ped = null;
  let ownPed = false;
  // An .odr that waits for the folder with its meshes: { odr, folder }
  let waiting = null;
  let item = null;
  let box = null;
  let name = '';
  let place = null;
  let part = 'translation';
  let undo = [];
  let gesture = null;
  let drag = null;
  let wheelTimer = 0;
  let pending = 0;

  const bone = () => ped.bones[BONES[place.bone][0]];
  const largest = () => Math.max(...box.getSize(new THREE.Vector3()).toArray(), 1e-6);
  const key = () => `gta-place:${name}`;

  function draw() {
    if (pending || !item) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (item) renderer.render(scene, camera);
    });
  }

  function resize() {
    const { clientWidth, clientHeight } = frame;
    if (!item || !clientWidth || !clientHeight) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(clientWidth, clientHeight, false);
    Object.assign(canvas.style, { width: `${clientWidth}px`, height: `${clientHeight}px` });
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }

  // From the model to the bone
  const matrixOf = ({ translation, rotation, size }) => new THREE.Matrix4()
    .compose(new THREE.Vector3(...translation), turnOf(rotation), new THREE.Vector3().setScalar(size / largest())).multiply(TO_GAME);

  // ---- Panel ----

  const format = (kind, value) => Number((value * PARTS[kind].factor).toFixed(PARTS[kind].decimals));
  const valuesOf = (kind) => (kind === 'size' ? [place.size] : place[kind]);

  function writeCode() {
    const move = place.translation.map((v) => v.toFixed(4)).join(', ');
    const turn = place.rotation.map((v) => v.toFixed(2)).join(', ');
    return [
      `local model = \`${modelName(name)}\``,
      'local ped = PlayerPedId()',
      'RequestModel(model)',
      'while not HasModelLoaded(model) do Wait(0) end',
      'local coords = GetEntityCoords(ped)',
      'local prop = CreateObject(model, coords.x, coords.y, coords.z, true, true, false)',
      `AttachEntityToEntity(prop, ped, GetPedBoneIndex(ped, ${BONES[place.bone][1]}), ${move}, ${turn}, true, true, false, true, 2, true)`,
      'SetModelAsNoLongerNeeded(model)',
    ].join('\n');
  }

  function showValues() {
    item.matrix.copy(matrixOf(place));
    item.updateMatrixWorld(true);
    for (const [kind, rows] of Object.entries(fields)) {
      rows.forEach(({ range, number }, k) => {
        const value = format(kind, valuesOf(kind)[k]);
        range.value = value;
        if (number !== document.activeElement) number.value = value;
      });
    }
    $('gta-code').textContent = writeCode();
    const factor = place.size / largest();
    $('gta-scale').textContent = Math.abs(factor - 1) < 0.005 ? t('gta.scaleSame') : t('gta.scale', { factor: Number(factor.toPrecision(4)) });
    draw();
  }

  function render() {
    for (const [id, value] of [['gta-poses', place?.pose], ['gta-bones', place?.bone], ['gta-tools', part]]) {
      for (const button of $(id).children) {
        button.classList.toggle('on', button.dataset.value === value);
        button.setAttribute('aria-checked', button.dataset.value === value);
      }
    }
    for (const kind of Object.keys(PARTS)) $(`gta-${kind}`).hidden = kind !== part;
    for (const { label, range, number } of Object.values(fields).flat()) {
      label.textContent = t(label.dataset.key.replace('move', `move.${place && onBody(place.bone) ? 'body' : 'hand'}`));
      for (const input of [range, number]) input.setAttribute('aria-label', label.textContent);
    }
    const tips = [`hold.tip.${part === 'size' ? 'scale' : part}`];
    if (part !== 'size' && matchMedia('(hover: hover)').matches) tips.push('hold.tip.wheel');
    $('gta-tip').textContent = [...tips, 'hold.tip.orbit'].map((text) => t(text)).join(' ');
    $('gta-undo').disabled = !undo.length;
    $('gta-ped').textContent = waiting ? t('gta.pedFolder', { folder: waiting.folder }) : t(ownPed ? 'gta.pedRemove' : 'gta.pedLoad');
    if (item && place) showValues();
  }

  // ---- Changes ----

  function attach() {
    ped.setPose(place.pose, place.bone === 'left');
    bone().add(item);
  }

  // Where this kind of object usually goes, with its front and its top as in real life
  function automatic(pose, target) {
    const left = target === 'left';
    const body = onBody(target);
    ped.setPose(pose, left);
    const usual = POSES[pose].item;
    const mirror = (values) => new THREE.Vector3(left ? -values[0] : values[0], values[1], values[2]);
    const holder = ped.bones[BONES[target][0]];
    const size = body ? { head: 0.28, back: 0.45 }[target] : usual.size;
    const extent = box.getSize(new THREE.Vector3()).multiplyScalar(size / largest());
    const front = body ? new THREE.Vector3(0, 0, target === 'back' ? -1 : 1) : mirror(usual.front).normalize();
    const up = body ? new THREE.Vector3(0, 1, 0) : mirror(usual.up);
    up.addScaledVector(front, -up.dot(front)).normalize();
    const right = new THREE.Vector3().crossVectors(up, front);
    const goal = holder.getWorldPosition(new THREE.Vector3());
    // Point of the object that goes there, from its middle
    const anchor = new THREE.Vector3();
    if (target === 'head') {
      goal.y += 0.12;
      anchor.y = -extent.y / 2;
    } else if (target === 'back') goal.add(new THREE.Vector3(0, -0.05, -0.14 - extent.z / 2));
    else if (usual.between) goal.x = 0;
    else {
      const fingers = axisOf(holder.matrixWorld, 0);
      const palm = axisOf(holder.matrixWorld, 2).multiplyScalar(left ? 1 : -1);
      if (usual.low) {
        // Inside the fist, by its lower part
        anchor.y = -extent.y * 0.35;
        goal.addScaledVector(palm, 0.03).addScaledVector(fingers, 0.035);
      } else {
        // It rests on the palm
        const depth = [right, up, front].reduce((sum, axis, k) => sum + Math.abs(axis.dot(palm)) * extent.getComponent(k), 0) / 2;
        goal.addScaledVector(palm, 0.02 + depth).addScaledVector(fingers, 0.03);
      }
    }
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, front));
    const center = box.getCenter(new THREE.Vector3()).multiplyScalar(size / largest());
    const position = goal.sub(center.add(anchor).applyQuaternion(turn));
    const local = holder.matrixWorld.clone().invert()
      .multiply(new THREE.Matrix4().compose(position, turn, new THREE.Vector3(1, 1, 1))).multiply(TO_GAME.clone().invert());
    const [offset, quaternion] = [new THREE.Vector3(), new THREE.Quaternion()];
    local.decompose(offset, quaternion, new THREE.Vector3());
    return { pose, bone: target, translation: offset.toArray().map((v) => round(v)), rotation: readTurn(quaternion), size: round(size) };
  }

  function change(values) {
    place = {
      ...place,
      ...values,
      translation: (values.translation || place.translation).map((v) => round(clamp(v, -2, 2))),
      size: round(clamp(values.size ?? place.size, 0.01, 5)),
    };
    showValues();
  }

  const middle = (values) => box.getCenter(new THREE.Vector3()).applyMatrix4(matrixOf(values));

  function begin(kind) {
    if (gesture?.kind === kind) return;
    commit();
    gesture = { kind, start: place, center: middle(place) };
  }

  // The middle of the object stays still
  function reshape(values) {
    const next = { ...gesture.start, ...values };
    const shift = gesture.center.clone().sub(middle(next));
    change({ ...values, translation: next.translation.map((v, k) => v + shift.getComponent(k)) });
  }
  const resizeBy = (ratio) => reshape({ size: clamp(gesture.start.size * ratio, 0.01, 5) });

  function store() {
    try {
      localStorage.setItem(key(), JSON.stringify(place));
    } catch (error) {
      console.error(error);
    }
  }

  function commit() {
    clearTimeout(wheelTimer);
    const done = gesture;
    gesture = null;
    if (!done || JSON.stringify(done.start) === JSON.stringify(place)) return;
    undo = [...undo.slice(1 - MAX_UNDO), done.start];
    status.textContent = '';
    store();
    render();
  }

  function replace(next) {
    begin('replace');
    place = next;
    attach();
    commit();
    render();
  }

  function back() {
    commit();
    if (!undo.length || !item) return;
    place = undo.pop();
    attach();
    store();
    render();
  }

  // ---- Mouse and touch ----

  const pointAt = ({ clientX, clientY }, [x, y] = [0, 0]) => {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX + x - rect.left) / rect.width) * 2 - 1, 1 - ((clientY + y - rect.top) / rect.height) * 2);
  };
  const catches = (event) => REACH.some((shift) => {
    raycaster.setFromCamera(pointAt(event, shift), camera);
    return raycaster.intersectObject(item, true).length > 0;
  });

  function startDrag(event) {
    if (!item || drag || !event.isPrimary || event.button !== 0 || event.target !== canvas || !catches(event)) return;
    // The camera does not turn at the same time
    event.stopPropagation();
    event.preventDefault();
    document.activeElement?.blur();
    canvas.setPointerCapture(event.pointerId);
    begin('drag');
    const holder = bone().matrixWorld.clone();
    const inverse = holder.clone().invert();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), gesture.center.clone().applyMatrix4(holder));
    const at = (pointer) => {
      raycaster.setFromCamera(pointAt(pointer), camera);
      return raycaster.ray.intersectPlane(plane, new THREE.Vector3())?.applyMatrix4(inverse);
    };
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, at, from: at(event), turn: bone().getWorldQuaternion(new THREE.Quaternion()) };
    canvas.style.cursor = 'grabbing';
  }

  function moveDrag(event) {
    if (!drag) {
      if (item && event.target === canvas && !event.buttons) canvas.style.cursor = catches(event) ? 'grab' : '';
      return;
    }
    if (event.pointerId !== drag.id || !gesture) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    const { start } = gesture;
    if (part === 'translation') {
      const step = drag.from && drag.at(event)?.sub(drag.from);
      if (step) change({ translation: start.translation.map((v, k) => v + step.getComponent(k)) });
    } else if (part === 'rotation') {
      const turn = new THREE.Quaternion().setFromAxisAngle(axisOf(camera.matrixWorld, 1), dx * 0.01)
        .multiply(new THREE.Quaternion().setFromAxisAngle(axisOf(camera.matrixWorld, 0), dy * 0.01));
      reshape({ rotation: readTurn(drag.turn.clone().invert().multiply(turn).multiply(drag.turn).multiply(turnOf(start.rotation))) });
    } else resizeBy(Math.exp((dx - dy) * 0.005));
  }

  function endDrag(event) {
    if (event.pointerId !== drag?.id) return;
    drag = null;
    canvas.style.cursor = '';
    commit();
  }

  function wheel(event) {
    if (!item || drag || event.target !== canvas || !catches(event)) return;
    event.stopPropagation();
    event.preventDefault();
    begin('wheel');
    gesture.ratio = (gesture.ratio || 1) * Math.exp(-clamp(event.deltaY, -100, 100) * 0.0008);
    resizeBy(gesture.ratio);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(commit, 350);
  }

  // ---- Opening and closing ----

  async function setUp() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    scene = new THREE.Scene();
    scene.background = new THREE.Color('#17181a');
    const sun = new THREE.DirectionalLight('#ffffff', 2.4);
    sun.position.set(-1, 2.5, 2);
    ped = new Ped();
    scene.add(sun, new THREE.HemisphereLight('#ffffff', '#55524c', 1.7), new THREE.GridHelper(6, 24, '#3a3b3e', '#27282b'), ped.root);
    camera = new THREE.PerspectiveCamera(38, 1, 0.02, 40);
    orbit = new OrbitControls(camera, canvas);
    orbit.minDistance = 0.25;
    orbit.maxDistance = 7;
    orbit.addEventListener('change', draw);
    // Before the camera controls, which listen to the canvas
    frame.addEventListener('pointerdown', startDrag, true);
    frame.addEventListener('pointermove', moveDrag);
    for (const type of ['pointerup', 'pointercancel']) frame.addEventListener(type, endDrag);
    frame.addEventListener('wheel', wheel, { capture: true, passive: false });
    new ResizeObserver(resize).observe(frame);
    const body = await loadPed().catch(() => null);
    if (body) {
      ped.setBody(body);
      ownPed = true;
    }
  }

  function look() {
    orbit.target.set(0, 1.2, 0.08);
    camera.position.set(place.bone === 'left' ? 0.95 : -0.95, 1.6, place.bone === 'back' ? -1.75 : 1.75);
    orbit.update();
  }

  function close() {
    if (!item) return;
    commit();
    drag = null;
    item.removeFromParent();
    item = null;
  }

  function readSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem(key()));
      const valid = POSES[saved?.pose] && BONES[saved.bone] && saved.size > 0
        && [saved.translation, saved.rotation].every((list) => list?.length === 3 && list.every(Number.isFinite));
      return valid ? saved : null;
    } catch {
      return null;
    }
  }

  async function open() {
    const model = getModel();
    if (!model || !showPage('gta')) return;
    status.textContent = '';
    waiting = null;
    undo = [];
    gesture = null;
    try {
      await setUp();
      if (page.hidden) return;
      ({ name } = model);
      // The resources are shared with the viewer, so they are not disposed here
      const copy = clone(model.scene);
      copy.updateMatrixWorld(true);
      box = new THREE.Box3().setFromObject(copy, true);
      item = new THREE.Group();
      item.matrixAutoUpdate = false;
      item.add(copy);
      place = readSaved() || automatic('tablet', 'right');
      attach();
      look();
      render();
      resize();
    } catch (error) {
      console.error(error);
      status.textContent = t('error.prefix', { message: describeError(error) });
    }
  }

  // ---- Page ----

  const options = (id, values, label, pick) => $(id).replaceChildren(...values.map((value) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: t(`${label}.${value}`) });
    button.dataset.value = value;
    button.dataset.i18n = `${label}.${value}`;
    button.setAttribute('role', 'radio');
    button.onclick = () => {
      if (!item) return;
      commit();
      pick(value);
      render();
    };
    return button;
  }));
  // With another pose or bone the object starts in its usual place. Undo brings back the previous one
  options('gta-poses', Object.keys(POSES), 'gta.pose', (pose) => {
    if (pose !== place.pose) replace(onBody(place.bone) ? { ...place, pose } : automatic(pose, place.bone));
  });
  options('gta-bones', Object.keys(BONES), 'gta.bone', (target) => {
    if (target === place.bone) return;
    replace(automatic(place.pose, target));
    look();
  });
  options('gta-tools', Object.keys(PARTS), 'gta.part', (value) => { part = value; });

  for (const [kind, { min, max, limit, step, factor, unit }] of Object.entries(PARTS)) {
    const labels = kind === 'size' ? ['gta.part.size'] : ['X', 'Y', 'Z'].map((axis) => `gta.${kind === 'rotation' ? 'turn' : 'move'}.${axis}`);
    fields[kind] = labels.map((text, k) => {
      const row = Object.assign(document.createElement('div'), { className: 'hold-axis' });
      const label = document.createElement('span');
      label.dataset.key = text;
      const range = Object.assign(document.createElement('input'), { type: 'range', min, max, step });
      const number = Object.assign(document.createElement('input'), { type: 'number', className: 'num', min: kind === 'size' ? 1 : -limit, max: limit, step });
      for (const input of [range, number]) {
        input.addEventListener('input', () => {
          const value = input.valueAsNumber / factor;
          if (!Number.isFinite(value) || !item || (kind === 'size' && value <= 0)) return;
          begin(`${kind}${k}`);
          if (kind === 'size') {
            reshape({ size: value });
            return;
          }
          const list = [...place[kind]];
          list[k] = value;
          if (kind === 'rotation') reshape({ rotation: list });
          else change({ translation: list });
        });
        input.addEventListener('change', () => {
          commit();
          if (item) input.value = format(kind, valuesOf(kind)[k]);
        });
      }
      const field = Object.assign(document.createElement('span'), { className: 'hold-number' });
      field.append(number, unit);
      row.append(label, range, field);
      $(`gta-${kind}`).append(row);
      return { label, range, number };
    });
  }

  $('gta-auto').onclick = () => { if (item) replace(automatic(place.pose, place.bone)); };
  $('gta-undo').onclick = back;
  $('gta-done').onclick = () => showPage();
  $('gta-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('gta-code').textContent);
      status.textContent = t('gta.copied');
    } catch {
      getSelection().selectAllChildren($('gta-code'));
      status.textContent = t('gta.copyManual');
    }
  };
  async function usePed(files) {
    if (!ped) return;
    status.textContent = t('gta.pedReading');
    try {
      const result = await readPed(waiting ? [waiting.odr, ...files] : files);
      waiting = result.body ? null : result;
      status.textContent = waiting ? t('gta.pedWaiting', { file: waiting.odr.name, folder: waiting.folder }) : '';
      if (result.body) {
        ped.setBody(result.body);
        ownPed = true;
        if (item) attach();
        await savePed(result.body);
      }
    } catch (error) {
      console.error(error);
      waiting = null;
      status.textContent = describeError(error);
    }
    render();
  }

  $('gta-ped').onclick = async () => {
    if (!ped) return;
    if (waiting || !ownPed) {
      $(waiting ? 'gta-ped-folder' : 'gta-ped-file').click();
      return;
    }
    await savePed(null).catch(console.error);
    ped.clearBody();
    ownPed = false;
    if (item) attach();
    render();
  };
  for (const id of ['gta-ped-file', 'gta-ped-folder']) {
    $(id).onchange = ({ target }) => {
      const files = [...target.files];
      target.value = '';
      if (files.length) usePed(files);
    };
  }

  // Files and folders that were dropped. Entries must be read before waiting for anything
  async function readDropped(entries) {
    const files = [];
    const walk = async (entry) => {
      if (entry.isFile) {
        if (/\.(odr|mesh)$/i.test(entry.name)) files.push(await new Promise((resolve, reject) => { entry.file(resolve, reject); }));
        return;
      }
      const reader = entry.createReader();
      // It gives them in groups
      for (;;) {
        const group = await new Promise((resolve, reject) => { reader.readEntries(resolve, reject); });
        if (!group.length) return;
        for (const child of group) await walk(child);
      }
    };
    for (const entry of entries) await walk(entry);
    return files;
  }

  $('gta-open').addEventListener('click', open);
  window.addEventListener('keydown', (event) => {
    if (page.hidden || drag || event.target.matches('input[type=number]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      back();
    }
  });
  onPageChange((value) => { if (value !== 'gta') close(); });

  render();
  return {
    refreshTranslations: render,
    // True if what was dropped is a ped and not another model to place
    drop({ items }) {
      if (page.hidden) return false;
      const entries = [...items].map((value) => value.webkitGetAsEntry?.()).filter(Boolean);
      if (!entries.some((entry) => entry.isDirectory || /\.(odr|mesh)$/i.test(entry.name))) return false;
      readDropped(entries).then(usePed, (error) => {
        console.error(error);
        status.textContent = describeError(error);
      });
      return true;
    },
  };
}
