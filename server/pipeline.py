"""Local Hunyuan3D-2mv pipeline wrapper with background removal and texture baking."""

from __future__ import annotations

import io
import os
from pathlib import Path
import sys

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
from PIL import Image
import torch
import trimesh

from texture_bake import bake_multiview_texture

SERVER_DIR = Path(__file__).resolve().parent
HUNYUAN_DIR = SERVER_DIR / "Hunyuan3D-2"


def _ensure_hy3dgen_on_path() -> None:
    if HUNYUAN_DIR.exists() and str(HUNYUAN_DIR) not in sys.path:
        sys.path.insert(0, str(HUNYUAN_DIR))


def _center_foreground(rgba: Image.Image, target_size: int = 512, fill_ratio: float = 0.84) -> Image.Image:
    """Center and pad an RGBA foreground image onto a square transparent canvas."""
    arr = np.asarray(rgba.convert("RGBA"))
    alpha = arr[:, :, 3]
    ys, xs = np.where(alpha > 20)
    if len(xs) == 0 or len(ys) == 0:
        return rgba.convert("RGBA").resize((target_size, target_size), Image.Resampling.LANCZOS)

    crop = rgba.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    cw, ch = crop.size
    max_side = max(cw, ch)
    scale = (target_size * fill_ratio) / max(max_side, 1)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = crop.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    ox = (target_size - nw) // 2
    oy = (target_size - nh) // 2
    canvas.paste(resized, (ox, oy), resized)
    return canvas


class Local3DPipeline:
    def __init__(self) -> None:
        self._shape_pipe = None
        self._rembg_session = None
        self.stage: str = "idle"
        self.progress: int = 0

    @property
    def is_loaded(self) -> bool:
        return self._shape_pipe is not None

    def _load_shape_pipeline(self) -> None:
        if self._shape_pipe is not None:
            return
        _ensure_hy3dgen_on_path()
        from huggingface_hub import snapshot_download
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32
        variant = "fp16" if device == "cuda" else None

        allow = ["hunyuan3d-dit-v2-mv-turbo/config.yaml"]
        if variant == "fp16":
            allow.append("hunyuan3d-dit-v2-mv-turbo/model.fp16.safetensors")
        else:
            allow.append("hunyuan3d-dit-v2-mv-turbo/model.safetensors")

        try:
            local_root = snapshot_download(
                repo_id="tencent/Hunyuan3D-2mv",
                allow_patterns=allow,
                local_files_only=True,
            )
        except Exception:
            local_root = snapshot_download(
                repo_id="tencent/Hunyuan3D-2mv",
                allow_patterns=allow,
            )

        pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
            local_root,
            subfolder="hunyuan3d-dit-v2-mv-turbo",
            variant=variant,
            torch_dtype=dtype,
        )
        pipe.to(device)
        if hasattr(pipe, "enable_flashvdm"):
            try:
                pipe.enable_flashvdm()
            except Exception:
                pass
        self._shape_pipe = pipe

    def _remove_bg(self, img: Image.Image) -> Image.Image:
        from rembg import new_session, remove

        if self._rembg_session is None:
            self._rembg_session = new_session("u2net")
        out = remove(img.convert("RGB"), session=self._rembg_session)
        return _center_foreground(out)

    def generate(
        self,
        raw_views: dict[str, bytes],
        remove_bg: bool = True,
        texture: bool = True,
        texture_size: int = 1024,
        steps: int = 12,
        octree_resolution: int = 256,
        max_faces: int = 15000,
    ) -> bytes:
        if "front" not in raw_views:
            raise ValueError("The 'front' view image is required.")

        try:
            self.stage = "removing_bg"
            self.progress = 5
            active_names = [n for n in ("front", "back", "left", "right") if raw_views.get(n)]
            clean_views: dict[str, Image.Image] = {}
            for idx, name in enumerate(active_names):
                img = Image.open(io.BytesIO(raw_views[name]))
                if remove_bg:
                    img = self._remove_bg(img)
                else:
                    img = _center_foreground(img.convert("RGBA"))
                clean_views[name] = img
                self.progress = 5 + int(10 * (idx + 1) / max(len(active_names), 1))

            self.stage = "loading_model"
            self.progress = 20
            self._load_shape_pipeline()
            self.progress = 30

            device = "cuda" if torch.cuda.is_available() else "cpu"
            generator = torch.Generator(device=device).manual_seed(42)

            self.stage = "generating_mesh"
            self.progress = 35
            with torch.inference_mode():
                meshes = self._shape_pipe(
                    image=clean_views,
                    num_inference_steps=steps,
                    octree_resolution=octree_resolution,
                    num_chunks=20000,
                    generator=generator,
                    output_type="trimesh",
                )
            self.progress = 70

            mesh: trimesh.Trimesh = meshes[0] if isinstance(meshes, (list, tuple)) else meshes

            if torch.cuda.is_available():
                torch.cuda.empty_cache()

            self.stage = "cleaning_mesh"
            self.progress = 74
            from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover

            mesh = FloaterRemover()(mesh)
            mesh = DegenerateFaceRemover()(mesh)
            if max_faces > 0:
                mesh = FaceReducer()(mesh, max_facenum=max_faces)
            self.progress = 80

            if texture:
                self.stage = "baking_texture"
                self.progress = 85
                mesh = bake_multiview_texture(mesh, clean_views, texture_size=texture_size)
                self.progress = 95

            self.stage = "exporting"
            self.progress = 97
            glb_bytes = mesh.export(file_type="glb")
            if isinstance(glb_bytes, str):
                glb_bytes = glb_bytes.encode("utf-8")
            self.progress = 100
            return bytes(glb_bytes)
        finally:
            self.stage = "idle"
            self.progress = 0
