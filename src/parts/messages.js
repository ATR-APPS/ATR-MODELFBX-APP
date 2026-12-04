// What is asked to Claude for each task

import modelPrompt from './prompt.md?raw';
import animationPrompt from './prompt-animation.md?raw';
import displayPrompt from './prompt-display.md?raw';
import importedPrompt from './prompt-imported.md?raw';
import minecraftPrompt from './prompt-minecraft.md?raw';
import particlesPrompt from './prompt-particles.md?raw';
import motionPrompt from './prompt-texture-motion.md?raw';

const IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i;
const MAX_IMAGES = 6;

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
const importedBlock = () => textBlock(importedPrompt);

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
    content.push(textBlock(particles ? `The model can also have the field "particles", if its design calls for them.\n${particlesPrompt}` : 'Do not add "particles".'));
  } else content.push(textBlock(`The final mesh will have about ${Math.round(Number(triangles)) || 5000} triangles. Detailed textures: ${detailed ? 'on (use patterns and grain where the material has them)' : 'off (plain colors, patterns only for real color designs such as stripes)'}.`));
  if (Object.hasOwn(STYLES, style)) content.push(textBlock(STYLES[style]));
  if (notes) content.push(textBlock(`${spec && !review ? 'Change requested by the user' : 'Instructions from the user'}:\n${String(notes).slice(0, 4000)}`));
  if (!spec) content.push(textBlock(`${images.length ? '' : 'There are no reference images: design the object yourself from the instructions, with real-life proportions and construction. '}Build the model. Reply with the JSON only.`));
  else if (imported) content.push(textBlock('Apply the requested change. Reply only with the JSON of what changes.'));
  else if (notes && !review) content.push(textBlock('Apply the requested change and keep everything else. Reply with the complete updated JSON only.'));
  else {
    content.push(textBlock('Compare the render with the references and the instructions (without references, with how the object looks in real life), view by view: proportions, position, angle, missing or floating parts, colors, stripe direction. Fix every difference and keep what is already right. Reply with the complete corrected JSON only.'));
  }
  return content;
}

// Movement and texture tasks can also place particles, because they need the same look at the model
const particlesBlock = (field) => textBlock(`You can also add or change the field "particles" next to "${field}": do it if the user asks for it, or if the model has none and something in it clearly needs them. Otherwise leave it out and the current ones are kept. An empty list removes them.\n${particlesPrompt}`);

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
  return content;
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
  return content;
}

function buildDisplayMessage({ name, kind, box, cubes, display, render, notes, review }) {
  if (!Array.isArray(cubes) || !cubes.length) throw new Error('cubes');
  const content = [
    textBlock(`Model "${name}", a Minecraft ${kind === 'block' ? 'block' : 'item'}. It fills from [${box.from}] to [${box.to}]. Its cubes:\n${JSON.stringify(cubes)}`),
    textBlock(`How it is placed now, with "anchor" in the middle of the model:\n${JSON.stringify(display)}`),
    textBlock('What is seen now in the game:'),
    imageBlock(render),
  ];
  if (notes) content.push(textBlock(`What the user asks for:\n${String(notes).slice(0, 2000)}`));
  if (review) content.push(textBlock(`You placed it like this. Check each picture: is it held by the right place, does it point to the right side, is it upside down or backwards, does it go through the body or out of the slot, is it too big or too small, does it cover the middle of the screen?${notes ? ' Is what the user asked for done, and the rest untouched?' : ''} Reply with {"display":{...}} with the views to correct. If all of them are right, repeat only "gui" without changes.`));
  else if (notes) content.push(textBlock('Do what the user asks for and leave the other views out of your answer. If the request is about the whole object, write every view it affects. Reply with {"display":{...}} only.'));
  else content.push(textBlock('Place it in the best way in every view: firstperson_righthand, thirdperson_righthand, gui, head, fixed and ground. Reply with {"display":{...}} only.'));
  return content;
}

export function buildRequest(body) {
  const { model, task, style } = body;
  if (task === 'display') return { model, system: displayPrompt, content: buildDisplayMessage(body) };
  if (task === 'animate') return { model, system: animationPrompt, content: buildAnimationMessage(body) };
  if (task === 'texture') return { model, system: motionPrompt, content: buildMotionMessage(body) };
  return { model, system: style === 'minecraft' ? minecraftPrompt : modelPrompt, content: buildMessage(body) };
}
