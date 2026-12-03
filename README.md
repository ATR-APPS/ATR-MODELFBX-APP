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
- **Animate or modify Blockbench files (local only):** Claude adds animations, particles, animated textures, colors or new parts to any `.bbmodel` made of cubes, keeping its original texture and animations.
- **Image to 3D by parts (local only):** Claude builds a clean model from images or a description, with style presets (low-poly, soft cartoon, sci-fi, urban realism) and a triangle and texture budget. The Minecraft preset designs items, blocks and mobs with cubes, bones and pixel art, and downloads them as `.bbmodel`. Mobs can include animations (idle, walk, attack, hurt, death), which play in the viewer and are kept in `.bbmodel` and GLB. Textures can be animated (`.mcmeta`) and models can have vanilla particles. **Minecraft pack** downloads a ZIP for Java 1.21.4+: resource pack and data pack for items and blocks, plus files for Nexo, Oraxen and ItemsAdder, or for MythicMobs with ModelEngine or BetterModel if it is a mob. It needs the app running with `npm run dev` and [Claude Code](https://claude.com/claude-code) installed and signed in on the same computer. The images and text you enter are sent to Claude.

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
