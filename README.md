# ATR MODELFBX

Convert 3D models to **FBX**, **OBJ**, **GLB** or a Minecraft-style **Blockbench** model, extract their textures and optimize them. Conversion runs entirely in the browser; your files never leave your computer.

**Live app:** https://atr-apps.github.io/ATR-MODELFBX-APP/

## Features

- **Input:** GLB, glTF (including Sketchfab's ZIP download), FBX, OBJ + MTL, DAE, STL, PLY and Blockbench (`.bbmodel`, with its animations and animated textures). Loose textures can be dropped next to the model or packed in a ZIP.
- **Output:** FBX with texture maps already connected to the materials, OBJ + MTL, or GLB.
- **Blockbench (.bbmodel):** turns the model into Minecraft-style cubes. It keeps only the outer shell, merges cubes greedily and paints a pixel-art texture (1 texel = 1 Blockbench unit) sampled from the original textures. Resolution and texture pixels per cube are adjustable.
- **Textures:** extracts the original image files, with optional optimization (power-of-two sizes with a maximum, or an exact size, plus high-quality compression).
- **Model:** removes duplicate vertices and reduces polygons while preserving UVs and materials.
- **My models:** models generated with Claude and Blockbench files you open are kept in the browser, with a thumbnail and everything needed to continue them. Several can be joined in a single Minecraft pack.
- **Animate or modify Blockbench files (needs Claude Code):** Claude adds animations, particles, animated textures, colors or new parts to any `.bbmodel` made of cubes, keeping its original texture and animations.
- **Place in the game:** choose how an item or block is seen in first person, third person, on the head, in the inventory, on the ground and in an item frame, with the same measures as Minecraft. Drag it, type the numbers or let Claude do it; the result goes in the `.bbmodel` and in the Minecraft pack. Other Blockbench formats (generic, Bedrock, entities) are first copied as a Java item, if their cubes follow the rules of the game.
- **Place in GTA V (FiveM):** hold any model in the hand of a player with the bones of the game, in several poses, or put it on the head or the back. It writes the `AttachEntityToEntity` code and the scale for Blender. You can use your own ped (`.odr` from OpenIV), which stays in your browser.
- **Image to 3D by parts (needs Claude Code):** Claude builds a clean model from images or a description, with style presets (low-poly, soft cartoon, sci-fi, urban realism) and a triangle and texture budget. The Minecraft preset designs items, blocks and mobs with cubes, bones and pixel art, and downloads them as `.bbmodel`. Mobs can include animations (idle, walk, attack, hurt, death), which play in the viewer and are kept in `.bbmodel` and GLB. Textures can be animated (`.mcmeta`) and models can have vanilla particles. **Minecraft pack** downloads a ZIP for Java 1.21.4+: resource pack and data pack for items and blocks, plus files for Nexo, Oraxen and ItemsAdder, or for MythicMobs with ModelEngine or BetterModel if it is a mob. The images and text you enter are sent to Claude.

## Connecting Claude

The features that use Claude run on your own [Claude Code](https://claude.com/claude-code), installed and signed in on your Windows computer, with [Node.js](https://nodejs.org). In **Image to 3D**, press **Connect Claude**, download the connector and open it. It stays in `%LOCALAPPDATA%\ATR-Claude` and starts with Windows. To remove it, open the same file again and type `Q`.

The connector (`connector/atr-claude.mjs`) only listens on `127.0.0.1`, only accepts requests from the published web, and runs Claude without tools, so it cannot read or change your files. On other systems: `node connector/atr-claude.mjs serve`. With `npm run dev` it is not needed.

## Development

```bash
npm install
npm run dev
```

## Deployment

Every push to `main` builds the project and publishes it to GitHub Pages automatically.

## Contributing

Contributions are welcome.

1. Fork the repository and create a branch for your change.
2. Install the dependencies with `npm install` and test with `npm run dev`.
3. Make sure `npm run build` succeeds.
4. Open a pull request describing what changes and why.

For bugs or ideas, open an [issue](https://github.com/ATR-APPS/ATR-MODELFBX-APP/issues).

## Project structure

```
connector/             connects the published web with Claude Code
src/
  main.js              UI and main flow
  files.js             file and ZIP reading
  utils.js
  model/               format loaders and mesh tools
  parts/               image to 3D: shapes, textures and modeling prompt
  export/              FBX and OBJ writers, voxelizer and Blockbench writer
  textures/            image processing and optimization
  viewer/              3D viewer
  ui/                  UI components
  styles/
public/
  draco/               Draco decoder
```

## License

[MIT](LICENSE)
