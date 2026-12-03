import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt.md');
const MINECRAFT_PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt-minecraft.md');
const ANIMATION_PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt-animation.md');
const MOTION_PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt-texture-motion.md');
const PARTICLES_PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt-particles.md');
const IMPORTED_PROMPT = path.resolve(import.meta.dirname, 'src/parts/prompt-imported.md');
const MODELS = ['opus', 'sonnet'];
const IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i;
const MAX_BODY = 40 * 1024 * 1024;
const MAX_IMAGES = 6;
const TIMEOUT = 20 * 60 * 1000;

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function imageBlock(dataUrl) {
  const [, type, data] = IMAGE.exec(dataUrl) || [];
  if (!data) throw new Error('image');
  return { type: 'image', source: { type: 'base64', media_type: type.toLowerCase(), data } };
}

const STYLES = {
  lowpoly: `Required art style: stylized low-poly game prop, whatever the style of the references.
- Reinterpret the object: keep its identity, pose, main proportions and recognizable features, but simplify them into clean, chunky, slightly exaggerated shapes with a clear silhouette.
- Use "shading":"flat" on the main volumes so their facets are visible, with "detail" around 0.6 on large round ones. Small round accents (eyes, buttons, berries) can stay smooth.
- Use a small palette of flat, clean, slightly saturated colors. No realistic textures, dirt, noise or gradients; patterns only for real color designs such as stripes. Prefer the matte and satin finishes.
- Turn fine detail (hair, fur, folds, engravings, scratches) into a few bold shapes, or leave it out.
Differences with the references that come from this style are intended, not mistakes.`,
  cartoon: `Required art style: soft cartoon, like a polished vinyl toy or a friendly animated film prop, whatever the style of the references.
- Reinterpret the object with round, inflated, chunky shapes: thick parts, short proportions, big readable features, gentle curves instead of straight lines. Nothing thin, sharp or realistic.
- "shading":"smooth" everywhere. No hard edges: generous "bevel" on every box, cylinder and extrude (20-45% of the smallest size), "curved":true on lathes and outlines, "roundEnds":true on tubes. Prefer spheres, lathes and tubes over boxes.
- Parts blend by overlapping deeply, as if they were soft and pressed together.
- Cheerful, clean, saturated colors with a small harmonious palette: one main color, one or two accents, and slightly darker or lighter versions of them for secondary parts. No textures, dirt or grain; patterns only for simple designs such as dots or stripes.
- "satin" for most surfaces and "glossy" for eyes, candy, glass-like or wet things. If it has a face: big glossy dark eyes with a small white highlight sphere on each, simple smile, optional pink cheeks.
Differences with the references that come from this style are intended, not mistakes.`,
  scifi: `Required art style: hard-surface science fiction prop from a modern AAA game, whatever the style of the references.
- Redesign the object as advanced but believable technology: a strong main silhouette with angled cuts, then layered armor plates separated by thin dark gaps, then small functional details (vents, bolts, rails, cables, pistons, screens, warning marks). Keep quiet areas between detailed ones.
- Build plates with "extrude" (outlines with chamfered corners) and boxes with a small "bevel". "shading":"smooth" everywhere, hard edges stay sharp. Plates float slightly over a darker inner core, so the gaps read as depth.
- Colors: a dominant neutral (off-white, gray or gunmetal), a dark secondary (#1e2126 to #33383f), one small painted accent, and ONE glowing color.
- Light: use the "glow" finish with a bright saturated color on thin strips, cores, screens and indicators, always set into a dark frame. About 5% of the surface, never more than 10%.
- Finishes: "metal" for bare mechanical parts, "satin" for painted plates, "matte" for rubber and grips, "glass" for covers over glowing cores.
- Surface: pattern "panels" on large plates ("color2" a darker version, "repeat" [2,2] to [4,4], "relief" 0.5), "brushed" on bare metal, "grain" 0.1 to 0.3. Extra material field "wear" 0..1: dirt and chipped edges, use 0.1 to 0.3.
Differences with the references that come from this style are intended, not mistakes.`,
  gta: `Required art style: a prop from a realistic open-world game like Grand Theft Auto V, whatever the style of the references. Grounded, believable, slightly used, efficient geometry with the richness in the textures.
- Real-world proportions and construction: correct thickness of boards, plates, tubes and fabric, visible joints, seams, hinges, screws, feet, rims and handles. Nothing chunky, cute or exaggerated; if the reference is a cartoon, design the object as it would exist in real life.
- "shading":"smooth" everywhere. Put a small realistic "bevel" on manufactured edges. Keep tiny details as geometry only when they change the silhouette.
- Muted, slightly desaturated, realistic colors. Pure white, pure black and fully saturated colors do not exist: use values between about #1c1c1c and #dedad2.
- Every material needs surface: a fitting pattern (wood, planks, fabric, leather, rust, concrete, brushed, bricks, noise) with "color" and "color2" close to each other, "grain" 0.3 to 0.7, "relief" 0.3 to 0.8, and a realistic "finish".
- Extra material field "wear" 0..1: dirt near the edges, stains and chipped paint. Use 0.25 to 0.6 on most things, less on new, glass or glowing ones.
- Extra pattern "photo": takes the texture from a piece of a reference image. {"name":"label","pattern":"photo","image":1,"rect":[0.31,0.42,0.48,0.6],"color":"#a33b2a","repeat":[1,1]}. "image" is the number of the reference, "rect" is [left, top, right, bottom] from 0 to 1 of that image, "color" is the average color of the piece. This is what makes the prop look real, so use it wherever a reference shows the surface clearly:
  - For labels, signs, screens, logos, text and printed designs: crop exactly the design and put it on a thin box or extrude with the same proportions in front of the surface. On a round object use a cylinder slightly larger than it, with "arc" to cover only the label.
  - For materials (wood, fabric, metal, stone): crop a clean area that contains only that material, without background, edges, other parts, strong shadows or highlights, and repeat it if needed (repeats are mirrored).
  - The piece must be seen from the front, without strong perspective. The whole piece covers each face of a box, the front and back of an extrude, or the full turn of a round part. Measure the rect carefully: a wrong crop looks worse than a pattern. Do not use it when the reference is a drawing or has flat colors, except for its labels.
Differences with the references that come from this style are intended, not mistakes.`,
};

const textBlock = (text) => ({ type: 'text', text });

// Models opened from a file: Claude answers only with the changes
const importedBlock = () => textBlock(fs.readFileSync(IMPORTED_PROMPT, 'utf8'));

function buildMessage({ images, notes, triangles, detailed, style, kind, cubes, pixels, motion, particles, review, spec, render, problems }) {
  if (!Array.isArray(images) || images.length > MAX_IMAGES || (!images.length && !spec && !notes)) throw new Error('images');
  const content = [];
  images.forEach((image, i) => content.push(textBlock(`Reference image ${i + 1}:`), imageBlock(image)));
  if (spec) {
    content.push(textBlock(`Current model:\n${JSON.stringify(spec)}`));
    if (render) {
      content.push(
        textBlock('Render of the current model. Top row: front, back, seen from +X. Bottom row: seen from -X, from above (front at the bottom), from below (front at the top).'),
        imageBlock(render),
      );
    }
    if (Array.isArray(problems) && problems.length) content.push(textBlock(`The program reported these errors, fix them:\n${problems.slice(0, 30).join('\n')}`));
  }
  const imported = style === 'minecraft' && spec?.imported;
  if (imported) content.push(importedBlock());
  if (style === 'minecraft') {
    const kinds = { item: 'It is an "item".', block: 'It is a "block".', entity: 'It is an "entity".' };
    content.push(textBlock(`${Object.hasOwn(kinds, kind) ? kinds[kind] : 'Choose the "kind" that fits the object.'} Use at most ${Math.round(Number(cubes)) || 60} cubes, copies included, and only as many as the design needs. Texture resolution: ${Number(pixels) || 16}x (${(Number(pixels) || 16) / 16} texture pixels per unit). ${motion ? 'The texture can be animated: use "textureAnimation" if it fits.' : 'The texture is not animated: do not add "textureAnimation", but keep it if the current model has it.'}`));
    content.push(textBlock(particles ? `The model can also have the field "particles", if its design calls for them.\n${particlesGuide()}` : 'Do not add "particles".'));
  } else content.push(textBlock(`The final mesh will have about ${Math.round(Number(triangles)) || 5000} triangles. Detailed textures: ${detailed ? 'on (use patterns and grain where the material has them)' : 'off (plain colors, patterns only for real color designs such as stripes)'}.`));
  if (Object.hasOwn(STYLES, style)) content.push(textBlock(STYLES[style]));
  if (notes) content.push(textBlock(`${spec && !review ? 'Change requested by the user' : 'Instructions from the user'}:\n${String(notes).slice(0, 4000)}`));
  if (!spec) content.push(textBlock(`${images.length ? '' : 'There are no reference images: design the object yourself from the instructions, with real-life proportions and construction. '}Build the model. Reply with the JSON only.`));
  else if (imported) content.push(textBlock('Apply the requested change. Reply only with the JSON of what changes.'));
  else if (notes && !review) content.push(textBlock('Apply the requested change and keep everything else. Reply with the complete updated JSON only.'));
  else {
    content.push(textBlock('Compare the render with the references and the instructions (without references, with how the object looks in real life), view by view: proportions, position, angle, missing or floating parts, colors, stripe direction. Fix every difference and keep what is already right. Reply with the complete corrected JSON only.'));
  }
  return { type: 'user', message: { role: 'user', content } };
}

const particlesGuide = () => fs.readFileSync(PARTICLES_PROMPT, 'utf8');

// Movement and texture tasks can also place particles, because they need the same look at the model
const particlesBlock = (field) => textBlock(`You can also add or change the field "particles" next to "${field}": do it if the user asks for it, or if the model has none and something in it clearly needs them. Otherwise leave it out and the current ones are kept. An empty list removes them.\n${particlesGuide()}`);

const ANIMATION_SETS = { basic: 'idle and walk', full: 'idle, walk, attack, hurt and death' };

function buildAnimationMessage({ spec, render, poses, animations, missing, particles, notes, review, problems }) {
  if (!Array.isArray(spec?.cubes)) throw new Error('spec');
  const content = [
    textBlock(`Model:\n${JSON.stringify(spec)}`),
    textBlock('Render of the model in its rest pose. Top row: front, back, seen from +X. Bottom row: seen from -X, from above (front at the bottom), from below (front at the top).'),
    imageBlock(render),
  ];
  if (poses) {
    content.push(
      textBlock(`Render of its current animations, one row for each in the same order (the first 6). Moments of each row: 0%, 20%, 40%, 60% and 95% of its length. Seen from the front and a little from +X, the grid is the ground.`),
      imageBlock(poses),
    );
  }
  if (Array.isArray(problems) && problems.length) content.push(textBlock(`The program reported these errors, fix them:\n${problems.slice(0, 30).join('\n')}`));
  if (spec.imported) content.push(importedBlock());
  const wanted = ANIMATION_SETS[Object.hasOwn(ANIMATION_SETS, animations) ? animations : 'basic'];
  if (review) content.push(textBlock('Check the poses of every animation: parts that separate or cut through others, feet under the ground or floating, wrong directions, stiff or exaggerated movement. Fix every mistake and keep what is already right.'));
  else if (spec.imported && !notes) content.push(textBlock(`Create only these animations, and leave the ones it already has as they are: ${(Array.isArray(missing) ? missing : []).filter((name) => ANIMATION_SETS.full.includes(name)).join(', ')}. Adapt them to this character.`));
  else if (spec.animations) content.push(textBlock('Apply the change requested by the user to the current animations, or add the ones requested, and keep the others as they are.'));
  else content.push(textBlock(`Create these animations: ${wanted}. Adapt them to this character, and add others only if the user names them.`));
  if (notes) content.push(textBlock(`${spec.animations && !review ? 'Change requested by the user' : 'What the user wrote about this character'}:\n${String(notes).slice(0, 4000)}`));
  if (particles && !review) content.push(particlesBlock('animations'));
  if (spec.imported) content.push(textBlock(`Reply with {"animations":[...]} only, with the new or changed animations, each one complete.${particles && !review ? ' If the user only asks for particles, reply with {"particles":[...]} only.' : ''}`));
  else content.push(textBlock(`Reply with {"animations":[...]} only, with every animation complete.${particles && !review && spec.animations ? ' If the user only asks for particles, reply with {"particles":[...]} only.' : ''}`));
  return { type: 'user', message: { role: 'user', content } };
}

function buildMotionMessage({ spec, render, particles, notes }) {
  if (!Array.isArray(spec?.cubes)) throw new Error('spec');
  const content = [
    textBlock(`Model:\n${JSON.stringify(spec)}`),
    textBlock('Render of the model. Top row: front, back, seen from +X. Bottom row: seen from -X, from above, from below.'),
    imageBlock(render),
  ];
  if (spec.imported) content.push(importedBlock());
  if (notes) content.push(textBlock(`What the user asks for:\n${String(notes).slice(0, 4000)}`));
  if (particles) content.push(particlesBlock('textureAnimation'));
  content.push(textBlock(`${spec.textureAnimation ? 'Improve its current "textureAnimation" with what the user asks for' : 'Animate its texture'}. Reply with {"textureAnimation":{...}} only.${particles ? ' If the user only asks for particles, reply with {"particles":[...]} only.' : ''}`));
  return { type: 'user', message: { role: 'user', content } };
}

// Keeps these runs independent when the dev server was started from a Claude Code session
function cleanEnv() {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

// Runs the Claude Code installed on this computer with no tools: it only looks at the images and writes JSON
function runClaude({ model, prompt, message, send }) {
  const child = spawn('claude', [
    '-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt-file', prompt, '--model', model, '--effort', 'high',
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  ], { cwd: os.tmpdir(), env: cleanEnv(), windowsHide: true });

  let pending = '';
  let written = '';
  let parts = 0;
  let errors = '';
  let finished = false;
  const finish = (event) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    send(event);
  };
  const timer = setTimeout(() => {
    finish({ type: 'error', code: 'timeout' });
    child.kill();
  }, TIMEOUT);

  const onEvent = (event) => {
    if (event.type === 'stream_event') {
      const { type, delta } = event.event;
      if (type === 'message_start') written = '';
      if (type !== 'content_block_delta' || delta.type !== 'text_delta') return;
      written += delta.text;
      const count = written.split(/"shape"|"from"|"length"/).length - 1;
      if (count !== parts) send({ type: 'progress', parts: (parts = count) });
    } else if (event.type === 'result') {
      if (event.is_error || event.subtype !== 'success') finish({ type: 'error', code: 'claude', message: String(event.result || event.subtype).slice(0, 400) });
      else finish({ type: 'result', text: event.result });
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      try {
        onEvent(JSON.parse(line));
      } catch {}
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-400); });
  child.stdin.on('error', () => {});
  child.on('error', (error) => finish({ type: 'error', code: error.code === 'ENOENT' ? 'missing' : 'claude', message: error.message }));
  child.on('close', () => finish({ type: 'error', code: 'claude', message: errors.trim() || 'Claude closed without an answer' }));
  child.stdin.end(`${JSON.stringify(message)}\n`);
  return child;
}

// Development only: lets the page opened on this computer ask Claude Code to model an image by parts
export function partsBuilder() {
  let active = null;
  return {
    name: 'parts-builder',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__parts', async (req, res) => {
        const reply = (status, body) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(body));
        };

        // Only this page, opened on this computer: never other websites or devices on the network
        const { host = '', origin } = req.headers;
        if (req.method !== 'POST' || !LOCAL_HOST.test(host) || origin !== `http://${host}`) return reply(403, { code: 'forbidden' });

        if (req.url === '/status') {
          execFile('claude', ['--version'], { timeout: 15000, windowsHide: true, env: cleanEnv() }, (error, stdout) => {
            reply(200, { ok: !error, version: error ? '' : stdout.trim() });
          });
          return undefined;
        }
        if (req.url !== '/generate') return reply(404, { code: 'request' });
        if (active) return reply(409, { code: 'busy' });

        const job = {};
        active = job;
        const release = () => { if (active === job) active = null; };
        let model;
        let message;
        let prompt;
        try {
          const body = await readJson(req);
          if (!MODELS.includes(body.model)) throw new Error('model');
          model = body.model;
          if (body.task === 'animate') {
            prompt = ANIMATION_PROMPT;
            message = buildAnimationMessage(body);
          } else if (body.task === 'texture') {
            prompt = MOTION_PROMPT;
            message = buildMotionMessage(body);
          } else {
            prompt = body.style === 'minecraft' ? MINECRAFT_PROMPT : PROMPT;
            message = buildMessage(body);
          }
        } catch {
          release();
          return reply(400, { code: 'request' });
        }

        res.setHeader('Content-Type', 'application/x-ndjson');
        res.setHeader('Cache-Control', 'no-store');
        const child = runClaude({
          model,
          prompt,
          message,
          send: (event) => {
            if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
            if (event.type !== 'progress') {
              release();
              res.end();
            }
          },
        });
        res.on('close', () => {
          release();
          child.kill();
        });
        return undefined;
      });
    },
  };
}
