const PRESETS = ['#ffffff', '#000000', '#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de'];

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function normalizeHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const raw = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `#${raw.toLowerCase()}`;
}

function hexToRgb(hex) {
  const norm = normalizeHex(hex) || '#ff3b30';
  const n = parseInt(norm.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function createColorPicker(button, { value = '#ff3b30', onChange } = {}) {
  let hsv = rgbToHsv(...hexToRgb(value));
  let currentHex = normalizeHex(value) || '#ff3b30';
  let open = false;

  const pop = document.createElement('div');
  pop.className = 'cp-pop';
  pop.hidden = true;
  pop.innerHTML = `
    <div class="cp-sv">
      <div class="cp-sv-thumb"></div>
    </div>
    <div class="cp-hue">
      <div class="cp-hue-thumb"></div>
    </div>
    <div class="cp-hex-row">
      <span class="cp-dot"></span>
      <input class="cp-hex" type="text" spellcheck="false" maxlength="7" aria-label="HEX">
    </div>
    <div class="cp-rgb-row">
      <label class="cp-rgb-cell"><input data-ch="0" type="number" min="0" max="255"><span>R</span></label>
      <label class="cp-rgb-cell"><input data-ch="1" type="number" min="0" max="255"><span>G</span></label>
      <label class="cp-rgb-cell"><input data-ch="2" type="number" min="0" max="255"><span>B</span></label>
    </div>
    <div class="cp-swatches">
      ${PRESETS.map((c) => `<button type="button" class="cp-swatch" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
    </div>
  `;
  document.body.append(pop);

  const svEl = pop.querySelector('.cp-sv');
  const svThumb = pop.querySelector('.cp-sv-thumb');
  const hueEl = pop.querySelector('.cp-hue');
  const hueThumb = pop.querySelector('.cp-hue-thumb');
  const dotEl = pop.querySelector('.cp-dot');
  const hexInput = pop.querySelector('.cp-hex');
  const rgbInputs = [...pop.querySelectorAll('.cp-rgb-cell input')];

  function render() {
    const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
    currentHex = rgbToHex(r, g, b);
    button.style.background = currentHex;
    dotEl.style.background = currentHex;
    svEl.style.backgroundColor = `hsl(${hsv.h}, 100%, 50%)`;
    svThumb.style.left = `${hsv.s * 100}%`;
    svThumb.style.top = `${(1 - hsv.v) * 100}%`;
    hueThumb.style.left = `${(hsv.h / 360) * 100}%`;
    if (document.activeElement !== hexInput) hexInput.value = currentHex.toUpperCase();
    const rgb = [r, g, b];
    rgbInputs.forEach((inp, i) => {
      if (document.activeElement !== inp) inp.value = String(rgb[i]);
    });
  }

  function emit() {
    render();
    onChange?.(currentHex);
  }

  function position() {
    const rect = button.getBoundingClientRect();
    const popW = 236;
    const popH = pop.offsetHeight || 280;
    let left = rect.left;
    if (left + popW > window.innerWidth - 12) left = window.innerWidth - popW - 12;
    left = Math.max(12, left);
    let top = rect.bottom + 8;
    if (top + popH > window.innerHeight - 12) top = rect.top - popH - 8;
    top = clamp(top, 12, Math.max(12, window.innerHeight - popH - 12));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function openPop() {
    if (open) return;
    open = true;
    pop.hidden = false;
    render();
    position();
  }

  function close() {
    if (!open) return;
    open = false;
    pop.hidden = true;
  }

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) close();
    else openPop();
  });

  function bindDrag(el, updateFn) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      updateFn(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (el.hasPointerCapture(e.pointerId)) updateFn(e);
    });
  }

  bindDrag(svEl, (e) => {
    const rect = svEl.getBoundingClientRect();
    hsv.s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    hsv.v = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    emit();
  });

  bindDrag(hueEl, (e) => {
    const rect = hueEl.getBoundingClientRect();
    hsv.h = clamp((e.clientX - rect.left) / rect.width, 0, 0.9999) * 360;
    emit();
  });

  hexInput.addEventListener('input', () => {
    const norm = normalizeHex(hexInput.value);
    if (!norm) return;
    hsv = rgbToHsv(...hexToRgb(norm));
    emit();
  });
  hexInput.addEventListener('blur', render);

  rgbInputs.forEach((inp) => {
    inp.addEventListener('input', () => {
      const rgb = rgbInputs.map((el) => clamp(Number(el.value) || 0, 0, 255));
      hsv = rgbToHsv(...rgb);
      emit();
    });
    inp.addEventListener('blur', render);
  });

  for (const sw of pop.querySelectorAll('.cp-swatch')) {
    sw.addEventListener('click', () => {
      hsv = rgbToHsv(...hexToRgb(sw.dataset.color));
      emit();
    });
  }

  window.addEventListener('pointerdown', (e) => {
    if (open && !pop.contains(e.target) && e.target !== button) close();
  });
  const reposition = () => { if (open) position(); };
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, { capture: true, passive: true });
  window.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
    }
  }, true);

  render();

  return {
    setValue(hex) {
      const norm = normalizeHex(hex);
      if (!norm || norm === currentHex) return;
      hsv = rgbToHsv(...hexToRgb(norm));
      render();
    },
    getValue: () => currentHex,
    close,
  };
}
