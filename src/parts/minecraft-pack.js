import * as THREE from 'three';
import { buildZip } from '../files.js';
import { isVersion5, readTree } from './bbmodel.js';
import { readSlot, slotOf } from './display.js';
import { PARTICLES_FIELD } from './particles.js';
import { writeMcmeta } from './texture-motion.js';

// Everything a Java 1.21.4+ server needs to use a model: resource pack, data pack and files for the most used plugins

const NAMESPACE = 'atr';
// Versions 1.21.4 to 26.3. The old fields are still required because 1.21.4 reads them
const RESOURCE_FORMATS = [46, 97];
const DATA_FORMATS = [61, 121];

const round = (x) => Math.round(x * 10000) / 10000 || 0;
const json = (value) => JSON.stringify(value, null, 2);
const lines = (...items) => `${items.flat().filter((item) => item !== null).join('\n')}\n`;

export const modelId = (name) => name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'model';
const titleOf = (id) => id.split('_').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

const BASES = [
  [/pickaxe|drill/, 'diamond_pickaxe'],
  [/sword|blade|katana|dagger|knife|saber|scythe|spear/, 'diamond_sword'],
  [/axe|hatchet/, 'diamond_axe'],
  [/shovel|spade/, 'diamond_shovel'],
  [/(^|_)hoe/, 'diamond_hoe'],
];
const baseItem = (id, kind) => (kind === 'item' && BASES.find(([pattern]) => pattern.test(id))?.[1]) || 'paper';

const packMeta = (description, [min, max]) => json({
  pack: { description, pack_format: min, supported_formats: [min, max], min_format: min, max_format: max },
});

// Game model from the Blockbench one: UVs always go from 0 to 16, and each cube turns around one axis
export function writeJavaModel(bbmodel, texture) {
  const { width } = bbmodel.resolution;
  return {
    credit: 'ATR Model FBX',
    ambientocclusion: true,
    ...(bbmodel.front_gui_light ? { gui_light: 'front' } : {}),
    textures: { 0: texture, particle: texture },
    elements: bbmodel.elements.filter((cube) => cube.faces && cube.visibility !== false).map((cube) => {
      const axis = (cube.rotation || []).findIndex(Boolean);
      return {
        name: cube.name,
        from: cube.from,
        to: cube.to,
        ...(axis >= 0 ? { rotation: { angle: cube.rotation[axis], axis: 'xyz'[axis], origin: cube.origin } } : {}),
        ...(cube.light_emission ? { light_emission: cube.light_emission } : {}),
        faces: Object.fromEntries(Object.entries(cube.faces)
          .filter(([, face]) => face.texture !== null && face.uv)
          .map(([side, face]) => [side, { uv: face.uv.map((v) => round((v * 16) / width)), texture: '#0', ...(face.rotation ? { rotation: face.rotation } : {}) }])),
      };
    }).filter((cube) => Object.keys(cube.faces).length),
    display: bbmodel.display,
  };
}

function resourceFiles({ id, model, texture, frames }) {
  return [
    [`assets/${NAMESPACE}/items/${id}.json`, json({ model: { type: 'minecraft:model', model: `${NAMESPACE}:item/${id}` } })],
    [`assets/${NAMESPACE}/models/item/${id}.json`, json(writeJavaModel(model, `${NAMESPACE}:item/${id}`))],
    ...textureFiles(`assets/${NAMESPACE}/textures/item/${id}.png`, texture, frames),
  ];
}

const textureFiles = (path, texture, frames) => [[path, texture], ...(frames ? [[`${path}.mcmeta`, writeMcmeta(frames)]] : [])];

// ---- Data pack: works on any server, without plugins ----

function particleName({ type, color, size }) {
  if (type !== 'dust') return `minecraft:${type}`;
  const [r, g, b] = [1, 3, 5].map((i) => (parseInt(color.slice(i, i + 2), 16) / 255).toFixed(3));
  return `minecraft:dust{color:[${r},${g},${b}],scale:${size.toFixed(2)}}`;
}

// Where the game draws a point of the model, in blocks from the place that holds it
function shownPlace([px, py, pz], { rotation = [0, 0, 0], translation = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const turn = new THREE.Euler(...rotation.map(THREE.MathUtils.degToRad), 'XYZ');
  return new THREE.Vector3(-px, py - 8, -pz).multiply(new THREE.Vector3(...scale)).applyEuler(turn)
    .add(new THREE.Vector3(...translation)).divideScalar(16).toArray();
}

// For the other players: the arm that holds the object hangs 18 degrees forward
function handPlace(point, slot) {
  const [x, y, z] = shownPlace(point, slot);
  const forward = y + 0.125;
  const [sin, cos] = [Math.sin(Math.PI / 10), Math.cos(Math.PI / 10)];
  return [-0.355 - x, 0.732 + forward * sin + z * cos, 0.181 + forward * cos - z * sin];
}

// For the one who holds it, whose hand is drawn in another place, in front of the eyes.
// A bit farther in the same direction, so the particles do not look huge
const VIEW_DISTANCE = 1.5;
function viewPlace(point, slot) {
  const [x, y, z] = shownPlace(point, slot);
  return [-0.56 - x, y - 0.52, 0.72 - z].map((v) => v * VIEW_DISTANCE);
}

const local = (place) => place.map((v) => `^${round(v) || ''}`).join(' ');
const command = (emitter, place, spread, viewers = '') => `particle ${particleName(emitter)} ${place} ${spread.map(round).join(' ')} ${emitter.speed} ${emitter.amount} normal${viewers && ` ${viewers}`}`;

function dataFiles({ id, kind, model, emitters }) {
  const path = `${NAMESPACE}:${id}`;
  const functions = new Map();
  const add = (name, ...content) => functions.set(name, [...(functions.get(name) || []), ...content]);
  // Oraxen gives its own name to the model
  const matcher = `*[minecraft:item_model="${NAMESPACE}:${id}"|minecraft:item_model="oraxen:${id}"]`;

  for (const emitter of emitters) {
    const loop = `every_${emitter.every}`;
    if (kind === 'block') {
      const place = local([emitter.point[0], emitter.point[1] - 0.5, emitter.point[2]]);
      add(loop, `execute as @e[type=minecraft:item_display,tag=${NAMESPACE}.${id}] at @s run ${command(emitter, place, emitter.spread)}`);
    } else {
      const { display } = model;
      const point = emitter.point.map((v) => v * 16);
      const scaled = (slot, times = 1) => emitter.spread.map((v) => v * slot.scale[0] * times);
      for (const side of ['mainhand', 'offhand']) {
        // The left hand is calculated as the reflection of the right one
        const left = side === 'offhand';
        const [third, first] = ['thirdperson', 'firstperson'].map((view) => readSlot(display, slotOf(view, left)));
        const held = left ? [-point[0], point[1], point[2]] : point;
        const sided = ([x, y, z]) => local([left ? -x : x, y, z]);
        const holder = `execute as @a[gamemode=!spectator] if items entity @s weapon.${side} ${matcher} at @s`;
        add(
          loop,
          `${holder} rotated ~ 0 run ${command(emitter, sided(handPlace(held, third)), scaled(third), '@a[distance=0.01..]')}`,
          `${holder} anchored eyes run ${command(emitter, sided(viewPlace(held, first)), scaled(first, VIEW_DISTANCE), '@s')}`,
        );
      }
    }
  }
  const loops = [...functions.keys()];
  for (const loop of loops) add(loop, `schedule function ${path}/${loop} ${loop.split('_')[1]}t replace`);
  if (loops.length) functions.set('start', loops.map((loop) => `function ${path}/${loop}`));
  functions.set('give', [`loot give @s loot ${path}`]);
  if (kind === 'block') {
    functions.set('place', [`execute at @s align xyz positioned ~0.5 ~0.5 ~0.5 rotated ~180 0 summon minecraft:item_display run function ${path}/place_display`]);
    functions.set('place_display', [
      `data merge entity @s {Tags:["${NAMESPACE}.${id}"],item:{id:"minecraft:paper",count:1,components:{"minecraft:item_model":"${path}"}}}`,
      'tp @s ~ ~ ~ ~ ~',
    ]);
    functions.set('remove', [`execute at @s run kill @e[type=minecraft:item_display,tag=${NAMESPACE}.${id},distance=..5,sort=nearest,limit=1]`]);
  }

  return [
    // A loot table, because the way of writing a name in a command changed in 1.21.5
    [`data/${NAMESPACE}/loot_table/${id}.json`, json({
      type: 'minecraft:command',
      pools: [{
        rolls: 1,
        entries: [{
          type: 'minecraft:item',
          name: `minecraft:${baseItem(id, kind)}`,
          functions: [
            { function: 'minecraft:set_components', components: { 'minecraft:item_model': path } },
            { function: 'minecraft:set_name', target: 'item_name', name: { text: titleOf(id) } },
          ],
        }],
      }],
    })],
    ...[...functions].map(([name, content]) => [`data/${NAMESPACE}/function/${id}/${name}.mcfunction`, lines(content)]),
  ];
}

function dataPack(title, items) {
  const starts = items.filter(({ emitters }) => emitters.length).map(({ id }) => `${NAMESPACE}:${id}/start`);
  return [
    ['pack.mcmeta', packMeta(title, DATA_FORMATS)],
    ...items.flatMap(dataFiles),
    ...(items.length > 1 ? [[`data/${NAMESPACE}/function/give_all.mcfunction`, lines(items.map(({ id }) => `function ${NAMESPACE}:${id}/give`))]] : []),
    ...(starts.length ? [['data/minecraft/tags/function/load.json', json({ values: starts })]] : []),
  ];
}

// ---- Plugins ----

function itemPlugins({ id, kind, model, box, texture, frames }) {
  const material = baseItem(id, kind).toUpperCase();
  const title = titleOf(id);
  const own = `${NAMESPACE}/${id}`;
  const height = Math.min(3, Math.max(1, Math.round(box.max[1] / 16)));
  const floors = Array.from({ length: height }, (_, i) => `0,${i},0`);
  const block = kind === 'block';
  return [
    [`plugins/Nexo/items/${id}.yml`, lines(
      `${id}:`,
      `  itemname: "${title}"`,
      `  material: ${material}`,
      '  Components:',
      `    item_model: ${NAMESPACE}:${id}`,
      block ? ['  Mechanics:', '    furniture:', '      rotatable: true', '      limited_placing:', '        roof: false', '        floor: true', '        wall: false', '      hitbox:', '        barriers:', ...floors.map((floor) => `          - ${floor}`)] : null,
    )],

    [`plugins/Oraxen/items/${id}.yml`, lines(
      `${id}:`,
      `  name: "${title}"`,
      `  material: ${material}`,
      '  pack:',
      '    generate_model: false',
      `    model: ${own}`,
      block ? ['  mechanics:', '    furniture:', '      type: DISPLAY_ENTITY', '      rotatable: true', '      properties:', '        display_transform: NONE', '      limited_placing:', '        roof: false', '        floor: true', '        wall: false', '      barriers:', ...floors.map((floor) => `        - ${floor}`)] : null,
    )],
    [`plugins/Oraxen/pack/models/${own}.json`, json(writeJavaModel(model, own))],
    ...textureFiles(`plugins/Oraxen/pack/textures/${own}.png`, texture, frames),

    [`plugins/ItemsAdder/contents/${NAMESPACE}/configs/${id}.yml`, lines(
      'info:',
      `  namespace: ${NAMESPACE}`,
      'items:',
      `  ${id}:`,
      `    name: "${title}"`,
      `    material: ${material}`,
      '    graphics:',
      `      model: item/${id}`,
      block ? ['    behaviours:', '      furniture:', '        entity: item_display', '        solid: true', '        opposite_direction: true', '        placeable_on:', '          floor: true', '          ceiling: false', '          walls: false', '        hitbox:', `          height: ${height}`, '          length: 1', '          width: 1', '        display_transformation:', '          transform: NONE', '          translation:', '            x: 0', '            y: 0.5', '            z: 0'] : null,
    )],
    [`plugins/ItemsAdder/contents/${NAMESPACE}/models/item/${id}.json`, json(writeJavaModel(model, `${NAMESPACE}:item/${id}`))],
    ...textureFiles(`plugins/ItemsAdder/contents/${NAMESPACE}/textures/item/${id}.png`, texture, frames),
  ];
}

function mythicMob({ id, emitters, animations, box }) {
  // Other authors use names such as "hammer_attack_1"
  const find = (word) => animations.find((name) => name === word) || animations.find((name) => name.toLowerCase().includes(word));
  const [attack, hurt] = ['attack', 'hurt'].map(find);
  const triggers = { attack: '~onAttack', hurt: '~onDamaged', death: '~onDeath' };
  const tall = box.max[1] / 16;
  const hostile = Boolean(attack);
  return lines(
    `${id}:`,
    // An adult husk attacks and does not burn in the sun; a pig only walks around
    `  Type: ${hostile ? 'HUSK' : 'PIG'}`,
    `  Display: '${titleOf(id)}'`,
    `  Health: ${Math.max(10, Math.round(tall * 15))}`,
    hostile ? `  Damage: ${Math.max(2, Math.round(tall * 3))}` : null,
    '  Options:',
    '    MovementSpeed: 0.25',
    '    Silent: true',
    '    RandomizeProperties: false',
    '    PreventOtherDrops: true',
    hostile ? '    Adult: true' : null,
    '  Skills:',
    `  - model{mid=${id}} @self ~onSpawn`,
    attack ? `  - state{mid=${id};s=${attack};li=1;lo=1} @self ~onAttack` : null,
    hurt ? `  - state{mid=${id};s=${hurt};li=1;lo=1} @self ~onDamaged` : null,
    emitters.map((emitter, i) => {
      const [x, y, z] = emitter.spread.map(round);
      const dust = emitter.type === 'dust' ? `;color=${emitter.color};size=${emitter.size}` : '';
      const trigger = triggers[emitter.when] || `~onTimer:${emitter.every}`;
      return `  - particles{p=${emitter.type}${dust};a=${emitter.amount};xs=${x};ys=${y};zs=${z};s=${emitter.speed}} @modelpart{mid=${id};pid=fx${i + 1}} ${trigger}`;
    }),
  );
}

// Beginnings of bone names that ModelEngine or BetterModel use for special things
const TAGS = /^(hi?|p|sp|ih|ir|il|g|l|b|ob|seg|tl|ik|jig|limb|[mp]?tag|glow|p[hcw]|p[rl]f?[al]|phip|p(head|rarm|larm|body|rleg|lleg)|cape|mount|hitbox|shadow)(_|$)/;

// Same model with the rules of the server plugins: a hitbox, a head that looks around, an empty bone where
// each particle comes out, and cubes that turn freely inside their own bone, because cubes alone cannot
export function writePluginModel(model, { emitters, box }) {
  const outliner = readTree(model);
  const groups = [];
  const collect = (items) => items.forEach((item) => {
    if (typeof item === 'string') return;
    groups.push(item);
    collect(item.children);
  });
  collect(outliner);
  // Already prepared for the plugins: only the points of the particles can be new
  const ready = groups.some((group) => group.name === 'hitbox');

  const newGroup = (name, origin, rotation, children) => ({
    name, origin: origin.map(round), rotation, color: 0, uuid: crypto.randomUUID(), export: true, mirror_uv: false, isOpen: false, locked: false, visibility: true, autouv: 0, children,
  });
  // The file looks the other way: X and Z change their sign
  const addPoints = (find) => emitters.forEach(({ bone, offset: [x, y, z] }, i) => {
    const parent = find(bone);
    const [px, py, pz] = parent?.origin || [0, 0, 0];
    (parent?.children || outliner).push(newGroup(`fx${i + 1}`, [px - x * 16, py + y * 16, pz - z * 16], [0, 0, 0], []));
  });
  const finish = (changes) => {
    const result = { ...model, outliner, ...changes };
    delete result.groups;
    if (isVersion5(model)) {
      const data = [];
      const split = (items) => items.map((item) => {
        if (typeof item === 'string') return item;
        const { children, ...group } = item;
        data.push({ ...group, children: [] });
        return { uuid: group.uuid, isOpen: false, children: split(children) };
      });
      result.outliner = split(outliner);
      result.groups = data;
    }
    return JSON.stringify(result);
  };
  if (ready) {
    const clean = (items) => {
      for (let i = items.length - 1; i >= 0; i--) {
        if (typeof items[i] === 'string') continue;
        if (/^fx\d+$/.test(items[i].name) && !items[i].children.length) items.splice(i, 1);
        else clean(items[i].children);
      }
    };
    clean(outliner);
    addPoints((bone) => groups.find((group) => group.name === bone));
    return finish({});
  }

  const used = new Set(['hitbox', ...emitters.map((_, i) => `fx${i + 1}`)]);
  const unique = (wanted) => {
    let name = wanted;
    for (let i = 2; used.has(name); i++) name = `${wanted}_${i}`;
    used.add(name);
    return name;
  };
  const byName = new Map();
  const labels = new Map();
  for (const group of groups) {
    if (!byName.has(group.name)) byName.set(group.name, group);
    const clean = String(group.name).toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    labels.set(group, unique(clean === 'head' ? 'hi_head' : TAGS.test(clean) ? `part_${clean}` : clean));
  }

  const elements = new Map(model.elements.map((element) => [element.uuid, { ...element }]));
  // The pivot of the hitbox is the height of the eyes
  const height = round(Math.max(4, box.max[1]));
  const head = groups.find((group) => labels.get(group) === 'hi_head');
  const middles = (head?.children || []).map((id) => elements.get(id)).filter((element) => element?.from).map((element) => (element.from[1] + element.to[1]) / 2);
  const eyes = middles.length ? middles.reduce((sum, y) => sum + y, 0) / middles.length : height * 0.85;

  const wrap = (items) => items.forEach((item, i) => {
    if (typeof item !== 'string') {
      wrap(item.children);
      return;
    }
    const element = elements.get(item);
    const turns = (element?.rotation || []).filter(Boolean);
    if (!turns.length || (element.type || 'cube') !== 'cube' || (turns.length === 1 && Math.abs(turns[0]) <= 45 && turns[0] % 22.5 === 0)) return;
    items[i] = newGroup(unique('turn'), element.origin, element.rotation, [item]);
    element.rotation = [0, 0, 0];
  });
  wrap(outliner);

  addPoints((bone) => byName.get(bone));

  const half = round(Math.max(4, (box.max[0] - box.min[0] + box.max[2] - box.min[2]) / 2) * 0.4);
  const hitbox = {
    name: 'hitbox', type: 'cube', uuid: crypto.randomUUID(), box_uv: false, rescale: false, locked: false, autouv: 0, color: 0, light_emission: 0,
    from: [-half, 0, -half], to: [half, height, half], rotation: [0, 0, 0], origin: [0, 0, 0],
    faces: Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((side) => [side, { uv: [0, 0, 0, 0], texture: null }])),
  };
  outliner.push(newGroup('hitbox', [0, Math.min(height, Math.max(1, eyes)), 0], [0, 0, 0], [hitbox.uuid]));

  const renamed = new Map(groups.map((group) => [group.uuid, labels.get(group)]));
  const stored = emitters.map((emitter) => ({ ...emitter, bone: labels.get(byName.get(emitter.bone)) || null }));
  for (const group of groups) group.name = labels.get(group);
  return finish({
    elements: [...elements.values(), hitbox],
    unhandled_root_fields: { ...model.unhandled_root_fields, ...(stored.length ? { [PARTICLES_FIELD]: stored } : {}) },
    ...(model.animations ? {
      animations: model.animations.map((animation) => ({
        ...animation,
        animators: Object.fromEntries(Object.entries(animation.animators || {}).map(([id, item]) => [id, renamed.has(id) ? { ...item, name: renamed.get(id) } : item])),
      })),
    } : {}),
  });
}

function mobPlugins({ id, json: source, emitters, animations, box }) {
  const plugin = writePluginModel(JSON.parse(source), { emitters, box });
  return [
    [`plugins/ModelEngine/blueprints/${id}.bbmodel`, plugin],
    [`plugins/BetterModel/models/${id}.bbmodel`, plugin],
    [`plugins/MythicMobs/mobs/${id}.yml`, mythicMob({ id, emitters, animations, box })],
  ];
}

// ---- Instructions ----

const GUIDES = {
  es: {
    file: 'LEEME.txt',
    head: (title) => [title.toUpperCase(), 'Para Minecraft Java 1.21.4 o más nuevo.', ''],
    mob: (ids, { events }) => [
      'Un mob con modelo propio necesita plugins: Minecraft por sí solo no puede añadir mobs nuevos.',
      'Necesitas MythicMobs y UNO de estos dos: BetterModel o ModelEngine. No uses los dos a la vez.',
      '',
      'INSTALAR',
      '1. Copia en la carpeta "plugins" de tu servidor lo que hay en "plugins", solo de los plugins que tengas.',
      '2. Recarga los modelos:',
      '   BetterModel:  /bettermodel reload',
      '   ModelEngine:  /meg reload models',
      '3. Recarga los mobs:  /mm reload',
      '4. Los jugadores necesitan el resource pack que crea el plugin:',
      '   BetterModel lo deja en  plugins/BetterModel/build.zip',
      '   ModelEngine lo deja en  plugins/ModelEngine',
      ids.length > 1 ? '5. Aparece los mobs:' : `5. Aparece el mob:  /mm m spawn ${ids[0]}`,
      ids.length > 1 ? ids.map((id) => `   /mm m spawn ${id}`) : null,
      '',
      'QUÉ INCLUYE',
      '- La cabeza sigue con la mirada, si el hueso se llama "head".',
      '- Las animaciones idle, walk y death se activan solas; attack y hurt las activa el archivo de MythicMobs.',
      events ? '- Las partículas están en el archivo de MythicMobs. Salen de los huesos "fx1", "fx2"…, que puedes mover en Blockbench.' : '- No incluye partículas.',
      `- Vida, daño, velocidad y comportamiento se cambian en  plugins/MythicMobs/mobs/${ids.length > 1 ? '' : `${ids[0]}.yml`}`,
    ],
    item: (ids, { base, events, blocks }) => [
      'OPCIÓN A: SIN PLUGINS',
      `1. Resource pack: en un mundo tuyo, copia  resource_pack/${base}_resource_pack.zip  en la carpeta "resourcepacks" del juego y actívalo en Opciones. En un servidor, usa "resource-pack" en server.properties.`,
      `2. Datapack: copia  datapack/${base}_datapack.zip  en la carpeta "datapacks" del mundo y escribe  /reload`,
      ids.length > 1 ? '3. Consigue todos los objetos:  /function atr:give_all   O uno solo:' : `3. Consigue el objeto:  /function atr:${ids[0]}/give`,
      ids.length > 1 ? ids.map((id) => `   /function atr:${id}/give`) : null,
      blocks.map((id, i) => `${i ? '  ' : '4.'} ${ids.length > 1 ? `Coloca "${id}"` : 'Colócalo'} donde estás, mirándote:  /function atr:${id}/place   Quita el más cercano:  /function atr:${id}/remove`),
      blocks.length ? '   Así es solo decoración: no se puede chocar con él. Para que sea sólido usa la opción B.' : null,
      '',
      'OPCIÓN B: CON NEXO, ORAXEN O ITEMSADDER',
      '1. Copia en la carpeta "plugins" de tu servidor solo la carpeta del plugin que uses.',
      '2. Recarga el plugin:',
      '   Nexo:        /nexo reload',
      '   Oraxen:      /oraxen reload all',
      '   ItemsAdder:  /iazip',
      `3. ${ids.length > 1 ? `Los objetos se llaman ${ids.map((id) => `"${id}"`).join(', ')} (en ItemsAdder, con "atr:" delante)` : `El objeto se llama "${ids[0]}" (en ItemsAdder, "atr:${ids[0]}")`}. Estos plugins ya envían el resource pack: no hace falta el de la opción A.`,
      events ? '4. Para las partículas copia también el datapack de la opción A.' : null,
      events && blocks.length ? `   En los bloques, las partículas solo salen de los colocados con  /function atr:${blocks.length > 1 ? 'NOMBRE' : blocks[0]}/place` : null,
      '',
      events && blocks.length < ids.length ? 'Las partículas salen al llevar el objeto en la mano. Su posición se calcula para el brazo quieto, así que no sigue cada golpe.' : null,
    ],
  },
  en: {
    file: 'README.txt',
    head: (title) => [title.toUpperCase(), 'For Minecraft Java 1.21.4 or newer.', ''],
    mob: (ids, { events }) => [
      'A mob with its own model needs plugins: Minecraft alone cannot add new mobs.',
      'You need MythicMobs and ONE of these two: BetterModel or ModelEngine. Do not use both at the same time.',
      '',
      'INSTALL',
      '1. Copy what is inside "plugins" to the "plugins" folder of your server, only for the plugins you have.',
      '2. Reload the models:',
      '   BetterModel:  /bettermodel reload',
      '   ModelEngine:  /meg reload models',
      '3. Reload the mobs:  /mm reload',
      '4. Players need the resource pack created by the plugin:',
      '   BetterModel leaves it in  plugins/BetterModel/build.zip',
      '   ModelEngine leaves it in  plugins/ModelEngine',
      ids.length > 1 ? '5. Spawn the mobs:' : `5. Spawn the mob:  /mm m spawn ${ids[0]}`,
      ids.length > 1 ? ids.map((id) => `   /mm m spawn ${id}`) : null,
      '',
      'WHAT IS INCLUDED',
      '- The head follows its target, if the bone is called "head".',
      '- The idle, walk and death animations start on their own; attack and hurt are started by the MythicMobs file.',
      events ? '- Particles are in the MythicMobs file. They come out of the bones "fx1", "fx2"…, which you can move in Blockbench.' : '- It has no particles.',
      `- Health, damage, speed and behavior are changed in  plugins/MythicMobs/mobs/${ids.length > 1 ? '' : `${ids[0]}.yml`}`,
    ],
    item: (ids, { base, events, blocks }) => [
      'OPTION A: WITHOUT PLUGINS',
      `1. Resource pack: in your own world, copy  resource_pack/${base}_resource_pack.zip  to the "resourcepacks" folder of the game and turn it on in Options. On a server, use "resource-pack" in server.properties.`,
      `2. Data pack: copy  datapack/${base}_datapack.zip  to the "datapacks" folder of the world and type  /reload`,
      ids.length > 1 ? '3. Get all the items:  /function atr:give_all   Or only one:' : `3. Get the item:  /function atr:${ids[0]}/give`,
      ids.length > 1 ? ids.map((id) => `   /function atr:${id}/give`) : null,
      blocks.map((id, i) => `${i ? '  ' : '4.'} Place ${ids.length > 1 ? `"${id}"` : 'it'} where you stand, facing you:  /function atr:${id}/place   Remove the nearest one:  /function atr:${id}/remove`),
      blocks.length ? '   This way it is only decoration, without collisions. Use option B to make it solid.' : null,
      '',
      'OPTION B: WITH NEXO, ORAXEN OR ITEMSADDER',
      '1. Copy only the folder of the plugin you use to the "plugins" folder of your server.',
      '2. Reload the plugin:',
      '   Nexo:        /nexo reload',
      '   Oraxen:      /oraxen reload all',
      '   ItemsAdder:  /iazip',
      `3. ${ids.length > 1 ? `The items are called ${ids.map((id) => `"${id}"`).join(', ')} (with "atr:" before the name in ItemsAdder)` : `The item is called "${ids[0]}" ("atr:${ids[0]}" in ItemsAdder)`}. These plugins already send the resource pack: the one in option A is not needed.`,
      events ? '4. For the particles, copy the data pack of option A too.' : null,
      events && blocks.length ? `   In blocks, particles only come out of the ones placed with  /function atr:${blocks.length > 1 ? 'NAME' : blocks[0]}/place` : null,
      '',
      events && blocks.length < ids.length ? 'Particles come out while the item is held. Their place is calculated for a still arm, so they do not follow every swing.' : null,
    ],
  },
};

// models: [{ name, native: { json, kind, frames, emitters, animations, box } }]. Several models share the same packs
export async function buildServerPack(models, language, packName) {
  const guide = GUIDES[language] || GUIDES.en;
  const ids = new Set();
  const named = models.map(({ name, native }) => {
    const wanted = modelId(name);
    let id = wanted;
    for (let i = 2; ids.has(id); i++) id = `${wanted}_${i}`;
    ids.add(id);
    return { ...native, id };
  });
  const base = packName ? modelId(packName) : named[0].id;
  const title = titleOf(base);
  const mobs = named.filter(({ kind }) => kind === 'entity');
  const items = await Promise.all(named.filter(({ kind }) => kind !== 'entity').map(async (item) => {
    const model = JSON.parse(item.json);
    return { ...item, model, texture: new Uint8Array(await (await fetch(model.textures[0].source)).arrayBuffer()) };
  }));
  const idsOf = (list) => list.map(({ id }) => id);
  const events = (list) => list.some(({ emitters }) => emitters.length > 0);
  const text = lines(
    guide.head(title),
    items.length ? guide.item(idsOf(items), { base, events: events(items), blocks: idsOf(items.filter(({ kind }) => kind === 'block')) }).flat() : null,
    items.length && mobs.length ? ['', '----------------------------------------', '', 'MOBS', ''] : null,
    mobs.length ? guide.mob(idsOf(mobs), { events: events(mobs) }).flat() : null,
  );
  const entries = [
    [guide.file, `\ufeff${text.replace(/\n/g, '\r\n')}`],
    // To look at them again in this web or in Blockbench
    ...named.map(({ id, json: source }) => [`${id}.bbmodel`, source]),
    ...mobs.flatMap(mobPlugins),
  ];
  if (items.length) {
    const resources = await buildZip([['pack.mcmeta', packMeta(title, RESOURCE_FORMATS)], ...items.flatMap(resourceFiles)]);
    entries.push(
      [`resource_pack/${base}_resource_pack.zip`, resources],
      [`datapack/${base}_datapack.zip`, await buildZip(dataPack(title, items))],
      [`plugins/Nexo/pack/external_packs/${base}.zip`, resources],
      ...items.flatMap(itemPlugins),
    );
  }
  return { id: base, entries };
}
