"""Local Hunyuan3D-2mv + Hunyuan3D-Paint pipeline wrapper with background removal."""

from __future__ import annotations

import gc
import io
import os
from pathlib import Path
import sys

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
from PIL import Image
import torch
import trimesh

from texture_bake import bake_multiview_texture, generate_normal_map

SERVER_DIR = Path(__file__).resolve().parent
HUNYUAN_DIR = SERVER_DIR / "Hunyuan3D-2"

MODEL_SUBFOLDERS = {
    "fast": "hunyuan3d-dit-v2-mv-turbo",
    "quality": "hunyuan3d-dit-v2-mv",
}


def _ensure_hy3dgen_on_path() -> None:
    for p in (str(SERVER_DIR), str(HUNYUAN_DIR)):
        if Path(p).exists() and p not in sys.path:
            sys.path.insert(0, p)


def _center_views_consistently(
    rgba_views: dict[str, Image.Image],
    target_size: int = 512,
    fill_ratio: float = 0.84,
) -> dict[str, Image.Image]:
    """Center and scale all views using a shared normalized scale so thin profiles stay proportional."""
    crops: dict[str, tuple[Image.Image, float, float]] = {}
    max_norm = 1e-6

    for name, img in rgba_views.items():
        rgba = img.convert("RGBA")
        orig_h = max(rgba.height, 1)
        alpha = np.asarray(rgba)[:, :, 3]
        ys, xs = np.where(alpha > 20)
        if len(xs) == 0 or len(ys) == 0:
            crop = rgba
        else:
            crop = rgba.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))

        nw = crop.width / orig_h
        nh = crop.height / orig_h
        max_norm = max(max_norm, nw, nh)
        crops[name] = (crop, nw, nh)

    scale = (target_size * fill_ratio) / max_norm
    result: dict[str, Image.Image] = {}
    for name, (crop, nw, nh) in crops.items():
        tw = max(1, min(target_size, int(round(nw * scale))))
        th = max(1, min(target_size, int(round(nh * scale))))
        resized = crop.resize((tw, th), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
        ox = (target_size - tw) // 2
        oy = (target_size - th) // 2
        canvas.paste(resized, (ox, oy), resized)
        result[name] = canvas

    return result


class Local3DPipeline:
    def __init__(self) -> None:
        self._shape_pipe = None
        self._loaded_mode: str | None = None
        self._paint_pipe = None
        self._rembg_session = None
        self.stage: str = "idle"
        self.progress: int = 0

    @property
    def is_loaded(self) -> bool:
        return self._shape_pipe is not None or self._paint_pipe is not None

    @property
    def current_model_name(self) -> str:
        mode = self._loaded_mode or "fast"
        return MODEL_SUBFOLDERS.get(mode, MODEL_SUBFOLDERS["fast"])

    def _unload_shape_pipeline(self) -> None:
        if self._shape_pipe is not None:
            self._shape_pipe = None
            self._loaded_mode = None
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

    def _unload_paint_pipeline(self) -> None:
        if self._paint_pipe is not None:
            self._paint_pipe = None
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

    def _load_shape_pipeline(self, model_mode: str = "fast") -> None:
        if model_mode not in MODEL_SUBFOLDERS:
            model_mode = "fast"
        if self._shape_pipe is not None and self._loaded_mode == model_mode:
            return

        self._unload_paint_pipeline()
        self._unload_shape_pipeline()
        _ensure_hy3dgen_on_path()
        from huggingface_hub import snapshot_download
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        subfolder = MODEL_SUBFOLDERS[model_mode]
        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32
        variant = "fp16" if device == "cuda" else None

        ckpt_name = "model.fp16.safetensors" if variant == "fp16" else "model.safetensors"
        allow = [f"{subfolder}/config.yaml", f"{subfolder}/{ckpt_name}"]

        local_root = None
        try:
            candidate = snapshot_download(
                repo_id="tencent/Hunyuan3D-2mv",
                allow_patterns=allow,
                local_files_only=True,
            )
            sub_dir = Path(candidate) / subfolder
            if (sub_dir / "config.yaml").exists() and (sub_dir / ckpt_name).exists():
                local_root = candidate
        except Exception:
            local_root = None

        if local_root is None:
            local_root = snapshot_download(
                repo_id="tencent/Hunyuan3D-2mv",
                allow_patterns=allow,
            )

        pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
            local_root,
            subfolder=subfolder,
            variant=variant,
            torch_dtype=dtype,
        )
        pipe.to(device)
        if model_mode == "fast" and hasattr(pipe, "enable_flashvdm"):
            try:
                pipe.enable_flashvdm()
            except Exception:
                pass

        self._shape_pipe = pipe
        self._loaded_mode = model_mode

    def _load_paint_pipeline(self) -> None:
        if self._paint_pipe is not None:
            return

        self._unload_shape_pipeline()
        _ensure_hy3dgen_on_path()
        from huggingface_hub import snapshot_download
        from hy3dgen.texgen import Hunyuan3DPaintPipeline

        allow = ["hunyuan3d-delight-v2-0/*", "hunyuan3d-paint-v2-0-turbo/*"]
        local_root = None
        try:
            candidate = snapshot_download(
                repo_id="tencent/Hunyuan3D-2",
                allow_patterns=allow,
                local_files_only=True,
            )
            p_cand = Path(candidate)
            if (p_cand / "hunyuan3d-delight-v2-0").exists() and (p_cand / "hunyuan3d-paint-v2-0-turbo").exists():
                local_root = candidate
        except Exception:
            local_root = None

        if local_root is None:
            local_root = snapshot_download(
                repo_id="tencent/Hunyuan3D-2",
                allow_patterns=allow,
            )

        pipe = Hunyuan3DPaintPipeline.from_pretrained(
            local_root,
            subfolder="hunyuan3d-paint-v2-0-turbo",
        )
        if torch.cuda.is_available() and hasattr(pipe, "enable_model_cpu_offload"):
            pipe.enable_model_cpu_offload()
        self._paint_pipe = pipe

    def _remove_bg(self, img: Image.Image) -> Image.Image:
        from rembg import new_session, remove

        if self._rembg_session is None:
            self._rembg_session = new_session("u2net")
        return remove(img.convert("RGB"), session=self._rembg_session)

    def generate(
        self,
        raw_views: dict[str, bytes],
        remove_bg: bool = True,
        texture_mode: str = "ai",
        texture_size: int = 1024,
        steps: int = 8,
        octree_resolution: int = 256,
        max_faces: int = 15000,
        model_mode: str = "fast",
        guidance_scale: float | None = None,
        normal_map: bool = False,
    ) -> bytes:
        if "front" not in raw_views:
            raise ValueError("The 'front' view image is required.")
        if model_mode not in MODEL_SUBFOLDERS:
            model_mode = "fast"
        if texture_mode not in ("ai", "project", "none"):
            texture_mode = "ai"

        if guidance_scale is None:
            guidance_scale = 7.5 if model_mode == "quality" else 5.5

        try:
            self.stage = "removing_bg"
            self.progress = 5
            all_names = ("front", "back", "left", "right", "top", "bottom")
            active_names = [n for n in all_names if raw_views.get(n)]
            raw_rgba: dict[str, Image.Image] = {}
            for idx, name in enumerate(active_names):
                img = Image.open(io.BytesIO(raw_views[name]))
                raw_rgba[name] = self._remove_bg(img) if remove_bg else img.convert("RGBA")
                self.progress = 5 + int(10 * (idx + 1) / max(len(active_names), 1))

            horiz_rgba = {k: v for k, v in raw_rgba.items() if k in ("front", "back", "left", "right")}
            shape_views = _center_views_consistently(horiz_rgba)

            self.stage = "loading_model"
            self.progress = 20
            self._load_shape_pipeline(model_mode)
            self.progress = 30

            device = "cuda" if torch.cuda.is_available() else "cpu"
            generator = torch.Generator(device=device).manual_seed(42)

            self.stage = "generating_mesh"

            def _on_step(step_idx: int, _t, _out) -> None:
                frac = min(1.0, (step_idx + 1) / max(steps, 1))
                self.progress = 30 + int(40 * frac)

            with torch.inference_mode():
                meshes = self._shape_pipe(
                    image=shape_views,
                    num_inference_steps=steps,
                    guidance_scale=guidance_scale,
                    octree_resolution=octree_resolution,
                    num_chunks=20000,
                    generator=generator,
                    output_type="trimesh",
                    callback=_on_step,
                    callback_steps=1,
                )
            self.progress = 72

            mesh: trimesh.Trimesh = meshes[0] if isinstance(meshes, (list, tuple)) else meshes

            if torch.cuda.is_available():
                torch.cuda.empty_cache()

            self.stage = "cleaning_mesh"
            self.progress = 75
            from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover

            mesh = FloaterRemover()(mesh)
            mesh = DegenerateFaceRemover()(mesh)
            if max_faces > 0:
                mesh = FaceReducer()(mesh, max_facenum=max_faces)
            self.progress = 80

            if texture_mode == "ai":
                self.stage = "painting_ai"
                self.progress = 82
                self._load_paint_pipeline()
                self.progress = 86
                prompt_images = [shape_views[k] for k in ("front", "back", "left", "right") if k in shape_views]
                mesh = self._paint_pipe(mesh, image=prompt_images)
                mat = getattr(mesh.visual, "material", None)
                if mat is not None and getattr(mat, "baseColorTexture", None) is not None:
                    tex_img = mat.baseColorTexture
                    if tex_img.width != texture_size or tex_img.height != texture_size:
                        tex_img = tex_img.resize((texture_size, texture_size), Image.Resampling.LANCZOS)
                        mat.baseColorTexture = tex_img
                    if normal_map:
                        mat.normalTexture = generate_normal_map(np.asarray(tex_img.convert("RGB")))
                self.progress = 95
            elif texture_mode == "project":
                self.stage = "baking_texture"
                self.progress = 85
                bake_views = {**shape_views}
                for extra in ("top", "bottom"):
                    if extra in raw_rgba:
                        bake_views[extra] = raw_rgba[extra]
                mesh = bake_multiview_texture(
                    mesh,
                    bake_views,
                    texture_size=texture_size,
                    normal_map=normal_map,
                )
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
