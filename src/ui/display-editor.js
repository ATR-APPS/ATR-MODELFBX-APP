import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ClaudeError, askClaude, checkClaude, wasConnected } from '../claude.js';
import { describeError, t } from '../i18n.js';
import { arrangeDisplay } from '../parts/arrange.js';
import { openBlockbench } from '../parts/bbmodel.js';
import { disposeModel } from '../parts/build.js';
import { FIST, VIEWS, automaticDisplay, cleanSlot, designMatrix, mirrorSlot, readDesign, readSlot, readTurn, sameHands, slotOf } from '../parts/display.js';
import { $ } from '../utils.js';
import { DisplayStage } from '../viewer/display-stage.js';
import { createConnect } from './connect-claude.js';
import { lockPage, onPageChange, showPage } from './pages.js';

// Page to place an item in the hands, the head, the inventory, the ground and the frame, by hand or with Claude.
// The item is dragged directly: the tool decides if it moves, turns or changes its size. The wheel always changes the size

// factor: what is shown for each unit of the file
const PARTS = {
  translation: { min: -40, max: 40, limit: 80, step: 0.1, decimals: 1, factor: 1, unit: '' },
  rotation: { min: -180, max: 180, limit: 360, step: 1, decimals: 0, factor: 1, unit: '°' },
  scale: { min: 1, max: 200, limit: 400, step: 1, decimals: 0, factor: 100, unit: '%' },
};
const HANDS = ['firstperson', 'thirdperson'];
const FIXED_CAMERA = ['firstperson', 'gui'];
const WIDE = 16 / 9;
const MAX_UNDO = 100;
// Pixels around the pointer, so thin items can be caught
const REACH = [[0, 0], [10, 0], [-10, 0], [0, 10], [0, -10]];
const THUMB = [208, 124];
const { degToRad } = THREE.MathUtils;
const turnOf = (rotation) => new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation.map(degToRad), 'XYZ'));
const axisOf = (matrix, k) => new THREE.Vector3().setFromMatrixColumn(matrix, k).normalize();

// getNative: the open model, see nativeOf. getClaude: the chosen Claude model. onSave: receives the new "display" after each change
export function createDisplayEditor({ getNative, getClaude, onSave }) {
  const page = $('hold-page');
  const frame = $('hold-view');
  const canvas = $('hold-canvas');
  const notes = $('hold-notes');
  const progress = $('hold-progress');

  let renderer = null;
  let orbit = null;
  let camera = null;
  let stage = null;
  let opened = null;
  let model = null;
  let display = {};
  let undo = [];
  // What is being done now: { kind, before, start: values as they are seen, pivot }
  let gesture = null;
  let drag = null;
  let wheelTimer = 0;
  let view = 'firstperson';
  // 'both', 'right' or 'left'
  let hand = 'both';
  let part = 'translation';
  let stretch = false;
  let connection = null;
  let job = null;
  let opening = 0;
  let pending = 0;
  const fields = {};
  const raycaster = new THREE.Raycaster();

  const isLeftHand = () => HANDS.includes(view) && hand === 'left';
  const slot = () => slotOf(view, isLeftHand());
  // What is seen: the game reflects the values of the left hand. The same step goes back
  const shown = (values) => (isLeftHand() ? mirrorSlot(values) : values);

  // ---- Picture ----

  function draw() {
    if (pending || !stage) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (stage && camera) renderer.render(stage.scene, camera);
    });
  }

  function resize() {
    const { clientWidth, clientHeight } = frame;
    if (!stage || !camera || !clientWidth || !clientHeight) return;
    // The first person has the shape of the screen of the game
    const first = view === 'firstperson';
    const width = first ? Math.min(clientWidth, clientHeight * WIDE) : clientWidth;
    const height = first ? width / WIDE : clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    for (const { style } of [canvas, $('hold-hud')]) Object.assign(style, { width: `${width}px`, height: `${height}px` });
    const aspect = width / height;
    if (camera.isOrthographicCamera) {
      camera.left = -camera.top * aspect;
      camera.right = camera.top * aspect;
    } else camera.aspect = aspect;
    camera.updateProjectionMatrix();
    // Changing the size erases the picture
    renderer.render(stage.scene, camera);
  }

  // Small pictures of all the views, drawn with the same renderer
  function drawThumbs() {
    if (!stage) return;
    const [width, height] = THUMB;
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    for (const button of $('hold-views').children) {
      const name = slotOf(button.dataset.value);
      stage.setSlot(name);
      stage.setValues(readSlot(display, name));
      renderer.render(stage.scene, stage.camera(width / height, false));
      button.querySelector('canvas').getContext('2d').drawImage(renderer.domElement, 0, 0);
    }
    stage.setSlot(slot());
    stage.setValues(readSlot(display, slot()));
    resize();
  }

  // ---- Panel ----

  const format = (name, value) => Number((value * PARTS[name].factor).toFixed(PARTS[name].decimals));

  function showValues() {
    const values = readSlot(display, slot());
    stage.setValues(values);
    for (const [name, rows] of Object.entries(fields)) {
      rows.forEach(({ range, number }, k) => {
        range.value = format(name, values[name][k]);
        if (number !== document.activeElement) number.value = range === document.activeElement ? range.value : format(name, values[name][k]);
      });
    }
    draw();
  }

  // Each slider goes to the same side as the item in the screen, because the axes of the game change in every view
  function arrangeFields() {
    const axes = [0, 1, 2].map((k) => axisOf(stage.mount.matrixWorld, k));
    if (isLeftHand()) axes[0].negate();
    camera.updateMatrixWorld();
    const order = view === 'thirdperson' ? { sides: 0, height: 2, depth: 1 } : { sides: 0, height: 1, depth: 2 };
    const towards = { sides: axisOf(camera.matrixWorld, 0), height: new THREE.Vector3(0, 1, 0), depth: axisOf(camera.matrixWorld, 2) };
    // Distance from the eyes. In the others, from the body or the wall
    if (['firstperson', 'ground'].includes(view)) towards.depth.negate();
    Object.entries(order).forEach(([key, k], i) => {
      const { row, label, range } = fields.translation[k];
      row.style.order = i;
      range.dir = axes[k].dot(towards[key]) < 0 ? 'rtl' : 'ltr';
      label.dataset.i18n = `hold.move.${key}`;
      // Without perspective the distance is not seen, and the game decides the height on the ground
      row.hidden = (view === 'gui' && key === 'depth') || (view === 'ground' && key === 'height');
    });
  }

  function nameFields() {
    for (const { label, range, number } of Object.values(fields).flat()) {
      if (!label.dataset.i18n) continue;
      label.textContent = t(label.dataset.i18n);
      for (const input of [range, number]) input.setAttribute('aria-label', label.textContent);
    }
  }

  function render() {
    const busy = Boolean(job);
    for (const [id, value] of [['hold-views', view], ['hold-hand', hand], ['hold-tools', part]]) {
      for (const button of $(id).children) {
        button.classList.toggle('on', button.dataset.value === value);
        button.setAttribute('aria-checked', button.dataset.value === value);
      }
    }
    $('hold-hand').hidden = !HANDS.includes(view);
    for (const name of Object.keys(PARTS)) $(`hold-${name}`).hidden = name !== part;
    $('hold-stretch-row').hidden = part !== 'scale';
    $('hold-stretch').checked = stretch;
    fields.scale.forEach(({ row, label }, k) => {
      row.hidden = k > 0 && !stretch;
      label.dataset.i18n = stretch ? `hold.stretch.${k}` : 'hold.part.scale';
    });
    nameFields();
    $('hold-hud').hidden = view !== 'firstperson';
    $('hold-tip').hidden = busy || !stage;
    const tips = [part];
    if (part !== 'scale' && matchMedia('(hover: hover)').matches) tips.push('wheel');
    if (!FIXED_CAMERA.includes(view)) tips.push('orbit');
    $('hold-tip').textContent = tips.map((name) => t(`hold.tip.${name}`)).join(' ');
    $('hold-hint').textContent = view === 'head' ? t('hold.headHint') : '';
    for (const element of page.querySelectorAll('.hold-side input, #hold-auto')) element.disabled = busy || !stage;
    notes.disabled = busy;
    $('hold-undo').disabled = busy || !undo.length;
    $('hold-done').disabled = busy;
    $('hold-cancel').hidden = !busy;
    $('hold-claude').hidden = busy || connection === 'off' || connection === 'missing';
    $('hold-claude').disabled = connection !== 'ready' || !stage;
    $('hold-claude').textContent = t(notes.value.trim() ? 'hold.claudeChange' : 'hold.claude');
    $('hold-connect').hidden = busy || !['off', 'missing'].includes(connection);
    $('hold-bar').hidden = !busy;
  }

  function setView() {
    if (!stage) return;
    // Different hands are not changed together unless the person asks for it
    if (hand === 'both' && HANDS.includes(view) && !sameHands(display, view)) hand = 'right';
    stage.setSlot(slot());
    camera = stage.camera(1, false);
    orbit.object = camera;
    orbit.enabled = !FIXED_CAMERA.includes(view);
    if (orbit.enabled) {
      orbit.target.fromArray(stage.view()[1]);
      orbit.update();
    }
    const [x, y, z] = readSlot(display, slot()).scale;
    stretch = x !== y || y !== z;
    arrangeFields();
    showValues();
    resize();
    render();
  }

  // ---- Changes ----

  function change(values) {
    const clean = cleanSlot(shown(values));
    display = { ...display, [slot()]: clean };
    if (HANDS.includes(view) && hand === 'both') display[slotOf(view, true)] = clean;
    showValues();
  }

  // The point that stays still when it turns or grows: the fist, or the middle of the item
  function pivotOf({ rotation, translation, scale }) {
    if (view === 'thirdperson') return new THREE.Vector3(...FIST);
    return stage.box.getCenter(new THREE.Vector3()).applyMatrix4(designMatrix()).multiplyScalar(16)
      .multiply(new THREE.Vector3(...scale)).applyQuaternion(turnOf(rotation)).add(new THREE.Vector3(...translation));
  }

  function begin(kind) {
    if (gesture?.kind === kind) return;
    commit();
    const start = shown(readSlot(display, slot()));
    gesture = { kind, before: JSON.stringify(display), start, pivot: pivotOf(start) };
  }

  // Changes the turn or the size from the beginning of the gesture, around its pivot
  function reshape({ rotation = gesture.start.rotation, scale = gesture.start.scale }) {
    const { start, pivot } = gesture;
    const point = pivot.clone().sub(new THREE.Vector3(...start.translation)).applyQuaternion(turnOf(start.rotation).invert())
      .divide(new THREE.Vector3(...start.scale)).multiply(new THREE.Vector3(...scale)).applyQuaternion(turnOf(rotation));
    change({ rotation, scale, translation: pivot.clone().sub(point).toArray() });
  }

  function resizeBy(ratio) {
    const { scale } = gesture.start;
    const sizes = scale.map(Math.abs);
    const safe = Math.min(4 / Math.max(...sizes), Math.max(0.01 / Math.min(...sizes), ratio));
    reshape({ scale: scale.map((v) => v * safe) });
  }

  function store() {
    onSave(display).catch((error) => {
      console.error(error);
      progress.textContent = t('error.prefix', { message: describeError(error) });
    });
  }

  function commit() {
    clearTimeout(wheelTimer);
    const done = gesture;
    gesture = null;
    if (!done || done.before === JSON.stringify(display)) return;
    undo = [...undo.slice(1 - MAX_UNDO), done.before];
    progress.textContent = '';
    render();
    drawThumbs();
    store();
  }

  function replace(next) {
    begin('replace');
    display = next;
    commit();
    setView();
  }

  function back() {
    commit();
    const last = undo.pop();
    if (!last) return;
    display = JSON.parse(last);
    setView();
    drawThumbs();
    store();
  }

  // ---- Mouse and touch ----

  const pointAt = ({ clientX, clientY }, [x, y] = [0, 0]) => {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX + x - rect.left) / rect.width) * 2 - 1, 1 - ((clientY + y - rect.top) / rect.height) * 2);
  };
  // Where the camera does not move, the item can be dragged from any place
  const catches = (event) => FIXED_CAMERA.includes(view) || REACH.some((shift) => {
    raycaster.setFromCamera(pointAt(event, shift), camera);
    return raycaster.intersectObject(stage.group, true).length > 0;
  });

  function startDrag(event) {
    if (!stage || job || drag || !event.isPrimary || event.button !== 0 || event.target !== canvas || !catches(event)) return;
    // The camera does not turn at the same time
    event.stopPropagation();
    event.preventDefault();
    document.activeElement?.blur();
    canvas.setPointerCapture(event.pointerId);
    begin('drag');
    const mount = stage.mount.matrixWorld.clone();
    const center = gesture.pivot.clone().divideScalar(16).applyMatrix4(mount);
    // Along the wall or the ground; in the other views, as it is seen
    const normal = { fixed: new THREE.Vector3(0, 0, 1), ground: new THREE.Vector3(0, 1, 0) }[view] || camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, center);
    const inverse = mount.clone().invert();
    const place = (pointer) => {
      raycaster.setFromCamera(pointAt(pointer), camera);
      return raycaster.ray.intersectPlane(plane, new THREE.Vector3())?.applyMatrix4(inverse).multiplyScalar(16);
    };
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: place(event), place, turn: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(mount)) };
    canvas.style.cursor = 'grabbing';
  }

  function moveDrag(event) {
    if (!drag) {
      if (stage && !job && event.target === canvas && !event.buttons) canvas.style.cursor = catches(event) ? 'grab' : '';
      return;
    }
    if (event.pointerId !== drag.id || !gesture) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    const { start } = gesture;
    if (part === 'translation') {
      const to = drag.place(event);
      if (!to || !drag.from) return;
      const step = to.sub(drag.from);
      if (view === 'ground') step.y = 0;
      change({ ...start, translation: start.translation.map((v, k) => v + step.getComponent(k)) });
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
    if (!stage || job || drag || event.target !== canvas || !catches(event)) return;
    event.stopPropagation();
    event.preventDefault();
    begin('wheel');
    gesture.ratio = (gesture.ratio || 1) * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.0008);
    resizeBy(gesture.ratio);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(commit, 350);
  }

  // ---- Opening and closing ----

  function setUp() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    orbit = new OrbitControls(new THREE.PerspectiveCamera(), canvas);
    orbit.minDistance = 0.6;
    orbit.maxDistance = 9;
    orbit.addEventListener('change', draw);
    // Before the camera controls, which listen to the canvas
    frame.addEventListener('pointerdown', startDrag, true);
    frame.addEventListener('pointermove', moveDrag);
    for (const name of ['pointerup', 'pointercancel']) frame.addEventListener(name, endDrag);
    frame.addEventListener('wheel', wheel, { capture: true, passive: false });
    new ResizeObserver(resize).observe(frame);
  }

  function close() {
    opening++;
    job?.abort();
    if (!stage) return;
    commit();
    drag = null;
    stage.dispose();
    disposeModel(opened.group);
    stage = opened = model = null;
  }

  async function open() {
    const native = getNative();
    if (!native || native.kind === 'entity' || !showPage('hold')) return;
    const turn = ++opening;
    progress.textContent = '';
    notes.value = '';
    undo = [];
    gesture = null;
    hand = 'both';
    render();
    checkStatus();
    try {
      setUp();
      const result = await openBlockbench({ name: 'model.bbmodel', bytes: new TextEncoder().encode(native.json) }, []);
      if (turn !== opening) {
        disposeModel(result.group);
        return;
      }
      opened = result;
      model = JSON.parse(native.json);
      display = model.display || {};
      stage = new DisplayStage(opened.group);
      setView();
      drawThumbs();
    } catch (error) {
      console.error(error);
      progress.textContent = t('error.prefix', { message: describeError(error) });
    }
  }

  // ---- Claude ----

  function setStatus(value) {
    connection = value;
    render();
  }

  async function checkStatus() {
    setStatus(null);
    setStatus(wasConnected() ? await checkClaude() : 'off');
  }

  const connect = createConnect({ onStatus: setStatus });

  function describe(error) {
    if (['missing', 'timeout', 'busy', 'answer', 'closed', 'off'].includes(error.code)) return t(`parts.error.${error.code}`);
    return t('parts.error.other', { message: error.message || error.code || String(error) });
  }

  async function arrange() {
    if (job || !stage) return;
    commit();
    const controller = new AbortController();
    job = controller;
    const start = Date.now();
    let name = 'placing';
    const show = () => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      progress.textContent = `${t(`parts.stage.${name}`)} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    };
    const timer = setInterval(show, 500);
    lockPage(true);
    render();
    show();
    let message = '';
    try {
      const result = await arrangeDisplay({
        // Another copy, because this one is being shown
        group: opened.group.clone(),
        model,
        kind: getNative().kind,
        display,
        notes: notes.value.trim(),
        claude: getClaude(),
        review: true,
        ask: async (body, parse) => {
          const text = await askClaude(body, controller.signal, () => {});
          try {
            return parse(text);
          } catch {
            throw new ClaudeError('answer');
          }
        },
        onStage: (value) => {
          name = value;
          show();
        },
        signal: controller.signal,
      });
      notes.value = '';
      replace(result.display);
      message = result.error ? t('hold.reviewFailed', { message: describe(result.error) }) : t('hold.ready');
    } catch (error) {
      if (controller.signal.aborted) message = t('parts.cancelled');
      else {
        console.error(error);
        if (['off', 'missing'].includes(error.code)) connection = error.code;
        message = describe(error);
      }
    } finally {
      clearInterval(timer);
      job = null;
      lockPage(false);
      progress.textContent = message;
      render();
    }
  }

  // ---- Page ----

  const options = (id, values, key, pick) => $(id).replaceChildren(...values.map((value) => {
    const button = Object.assign(document.createElement('button'), { type: 'button' });
    const label = document.createElement('span');
    button.dataset.value = value;
    button.setAttribute('role', 'radio');
    label.dataset.i18n = `${key}.${value}`;
    label.textContent = t(label.dataset.i18n);
    button.append(label);
    button.onclick = () => {
      if (job) return;
      commit();
      pick(value);
      render();
    };
    return button;
  }));
  options('hold-views', VIEWS, 'hold.view', (value) => {
    view = value;
    hand = 'both';
    setView();
  });
  for (const button of $('hold-views').children) button.prepend(Object.assign(document.createElement('canvas'), { width: THUMB[0], height: THUMB[1] }));
  options('hold-hand', ['both', 'right', 'left'], 'hold.hand', (value) => {
    hand = value;
    if (value === 'both' && stage && !sameHands(display, view)) replace({ ...display, [slotOf(view, true)]: readSlot(display, slotOf(view)) });
    else setView();
  });
  options('hold-tools', Object.keys(PARTS), 'hold.part', (value) => { part = value; });

  for (const [name, { min, max, limit, step, factor, unit }] of Object.entries(PARTS)) {
    fields[name] = ['X', 'Y', 'Z'].map((axis, k) => {
      // The letter is the one of Blockbench
      const row = Object.assign(document.createElement('div'), { className: 'hold-axis', title: axis });
      const label = document.createElement('span');
      if (name === 'rotation') label.dataset.i18n = `hold.turn.${k}`;
      const range = Object.assign(document.createElement('input'), { type: 'range', min, max, step });
      const number = Object.assign(document.createElement('input'), { type: 'number', className: 'num', min: -limit, max: limit, step });
      for (const input of [range, number]) {
        input.addEventListener('input', () => {
          const value = input.valueAsNumber / factor;
          if (!Number.isFinite(value) || !stage) return;
          begin(`${name}${k}`);
          const values = readSlot(display, slot());
          const list = [...values[name]];
          if (name === 'scale' && !stretch) list.fill(value || 0.01);
          else list[k] = name === 'scale' ? value || 0.01 : value;
          const next = shown({ ...values, [name]: list });
          if (name === 'translation') change(next);
          else reshape({ [name]: next[name] });
        });
        input.addEventListener('change', () => {
          commit();
          if (stage) input.value = format(name, readSlot(display, slot())[name][k]);
        });
      }
      const box = Object.assign(document.createElement('span'), { className: 'hold-number' });
      box.append(number, unit);
      row.append(label, range, box);
      $(`hold-${name}`).append(row);
      return { row, label, range, number };
    });
  }

  $('hold-stretch').onchange = ({ target }) => {
    stretch = target.checked;
    if (!stretch) {
      begin('stretch');
      reshape({ scale: new Array(3).fill(gesture.start.scale[0]) });
      commit();
    }
    render();
  };
  // Only the view that is shown
  $('hold-auto').onclick = () => {
    const automatic = automaticDisplay(readDesign(model), getNative().kind);
    const next = { ...display, [slot()]: readSlot(automatic, slot()) };
    if (HANDS.includes(view) && hand === 'both') next[slotOf(view, true)] = readSlot(automatic, slotOf(view, true));
    replace(next);
  };
  $('hold-undo').onclick = back;
  $('hold-done').onclick = () => showPage();
  $('hold-claude').onclick = arrange;
  $('hold-connect').onclick = connect;
  $('hold-cancel').onclick = () => job?.abort();
  notes.oninput = render;
  $('hold-open').addEventListener('click', open);
  window.addEventListener('keydown', (event) => {
    if (page.hidden || job || drag || event.target.matches('textarea, input[type=number]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      back();
    }
  });
  onPageChange((name) => { if (name !== 'hold') close(); });

  render();
  return { refreshTranslations: render };
}
