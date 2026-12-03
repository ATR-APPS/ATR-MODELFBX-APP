// Animated textures: the same drawing painted several times while some materials or drawn pixels get lighter and darker.
// Minecraft and Blockbench read the frames from a vertical strip.

const MAX_FRAMES = 16;
const MAX_HEIGHT = 4096;
const TICKS = 20;
const TURN = Math.PI * 2;

const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const fract = (x) => x - Math.floor(x);

// phase: 0 to 1 in each cycle; point: place in the model, in units; random: two fixed values of the pixel; sweep: range of the shine
const EFFECTS = {
  pulse: ({ phase }) => 0.3 * Math.sin(phase * TURN),
  flow: ({ phase, point, random }) => 0.3 * Math.sin((point[1] / 10 - phase) * TURN + random[0] * 1.4),
  flicker: ({ phase, random }) => 0.2 * Math.sin((phase + random[0]) * TURN) + 0.14 * Math.sin((phase * 2 + random[1]) * TURN),
  shine: ({ phase, point, sweep }) => {
    // The light crosses the model in the first part of the cycle, and then rests
    const place = sweep[0] - 4 + (sweep[1] - sweep[0] + 8) * (phase / 0.6);
    return 0.6 * Math.max(0, 1 - Math.abs(point[0] + point[1] + point[2] * 0.5 - place) / 3.5);
  },
};

const readEffect = (value, effect) => ({
  run: EFFECTS[effect],
  cycles: clamp(Math.round(Number(value.cycles)) || 1, 1, 4),
  strength: clamp(Number(value.strength ?? 1) || 0, 0.1, 2),
});

// Effects over the original drawings of an imported model: they point to cubes and colors
function readOriginal(spec, problems) {
  if (!spec.imported) return [];
  const cubes = new Set(spec.cubes.map((cube) => cube?.name));
  return (Array.isArray(spec.textureAnimation.original) ? spec.textureAnimation.original : []).flatMap((raw) => {
    if (!Object.hasOwn(EFFECTS, raw?.effect)) {
      problems.push(`textureAnimation: unknown effect "${raw?.effect}"`);
      return [];
    }
    const pick = (field, known) => {
      if (!Array.isArray(raw[field])) return null;
      const names = raw[field].map((name) => (field === 'colors' ? String(name).toLowerCase() : String(name)));
      for (const name of names) if (!known.has(name)) problems.push(`textureAnimation: unknown ${field} "${name}"`);
      return new Set(names.filter((name) => known.has(name)));
    };
    return [{ ...readEffect(raw, raw.effect), cubes: pick('cubes', cubes), colors: pick('colors', new Set(spec.colors)) }];
  });
}

function readEffects(raw, known, label, problems) {
  const effects = new Map();
  for (const [name, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    const effect = typeof value === 'string' ? value : value?.effect;
    if (!known.has(name)) problems.push(`textureAnimation: unknown ${label} "${name}"`);
    else if (!Object.hasOwn(EFFECTS, effect)) problems.push(`textureAnimation: unknown effect "${effect}"`);
    else effects.set(name, readEffect(value, effect));
  }
  return effects;
}

export function readTextureMotion(spec, size, problems) {
  const raw = spec.textureAnimation;
  if (!raw || typeof raw !== 'object') return null;
  const materials = readEffects(raw.materials, new Set((Array.isArray(spec.materials) ? spec.materials : []).map((item) => item?.name)), 'material', problems);
  const palette = readEffects(raw.palette, new Set(Object.keys(spec.palette || {})), 'palette character', problems);
  const original = readOriginal(spec, problems);
  const count = Math.min(MAX_FRAMES, Math.floor(MAX_HEIGHT / size));
  if ((!materials.size && !palette.size && !original.length) || count < 2) return null;
  const seconds = clamp(Number(raw.seconds) || 2, 0.8, 8);
  const frameTime = Math.max(1, Math.round((seconds * TICKS) / count));
  // keep: the movement that the original texture already had goes on under the new one
  return { materials, palette, original, keep: raw.keep === true, count, frameTime, seconds: (frameTime * count) / TICKS };
}

export function motionTone(effect, progress, place) {
  return effect.strength * effect.run({ ...place, phase: fract(progress * effect.cycles) });
}

export const writeMcmeta = ({ frameTime, sharp }) => JSON.stringify({ animation: { frametime: frameTime, interpolate: !sharp } }, null, 2);
