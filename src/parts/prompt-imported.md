This model was made by another person in Blockbench. The program keeps its file and its hand-painted texture, and you only write what changes. These rules replace the ones about writing the complete model:

- Cubes with "original":true keep their own drawn texture. You do not see it as text: look at the render. "colors" of a cube lists its main colors, and "colors" of the model lists all of them.
- Reply with ONE JSON object that has only the fields that change. What you do not mention stays exactly as it is, so never repeat cubes, bones or animations that do not change.
- "cubes": new cubes, or existing ones by their exact "name" with only the fields that change: {"name":"blade","to":[1,30,0.5]}. A resized cube stretches its drawing. A new cube needs a "material". If you give a "material" to an original cube, it loses its drawing on every side; "faces":{"front":"gold"} replaces only that side, and "art" draws over it.
- "bones": the same, for new or changed bones.
- "remove":["cube or bone name"]: a removed bone takes its child bones and cubes with it.
- "materials", "palette" and "art": only the new or changed ones.
- "recolor":[{"from":"#8a2be2","to":"#2b6fe2","cubes":["blade"]}]: changes the color of original drawings keeping their light and dark details. This is the way to make something blue, darker or golden. "from" must be one of the model's "colors"; include every shade of the same thing, each with its own "to". "cubes" is optional: without it, the whole model changes. The list replaces the current one, so repeat the entries that must stay.
- "textureAnimation" can have "original":[{"cubes":["gem"],"colors":["#ff2a3c"],"effect":"pulse","cycles":1,"strength":0.8}], for original drawings. "cubes" and "colors" are both optional, and together they only reach those colors of those cubes. "colors" must come from the model's list. Use them so only the part that shines moves. "materials" and "palette" only work for parts that have them. If the model has "originalTextureMoves":true, its drawing is already animated: your "textureAnimation" replaces that movement, and with "keep":true it is added to it.
- "particles": the complete list. Entries with "bone" and "at" are the ones it already had: copy them without changes to keep them, and use "cube" for new ones.
- "animations": only the new or changed ones, each one complete. "removeAnimations":["name"] deletes them.

Respect the author's style: new parts use the same level of detail, the same palette and the same size of pixels.
