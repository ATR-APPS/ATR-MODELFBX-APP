"""Local Hunyuan3D-2mv + Hunyuan3D-Paint pipeline wrapper with background removal."""

from __future__ import annotations

import gc
import io
import os
from pathlib import Path
import random
import sys

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
from PIL import Image
import torch
import trimesh

from texture_bake import bake_multiview_texture, generate_normal_map

SERVER_DIR = Path(__file__).resolve().parent
HUNYUAN_DIR = SERVER_DIR / "Hunyuan3D-2"
HUNYUAN21_DIR = SERVER_DIR / "Hunyuan3D-2.1"
HUNYUAN21_SHAPE_DIR = HUNYUAN21_DIR / "hy3dshape"

MODEL_SUBFOLDERS = {
    "fast": "hunyuan3d-dit-v2-mv-turbo",
    "quality": "hunyuan3d-dit-v2-mv",
    "v21": "hunyuan3d-dit-v2-1",
}


# In the app "left" is the photo taken from the viewer's left (the subject faces right, camera at -X),
# the same convention as texture_bake.VIEW_AXES. Hunyuan3D-2mv names the sides the other way round.
SHAPE_VIEW_NAMES = {"front": "front", "back": "back", "left": "right", "right": "left"}


def _with_smooth_normals(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """Set vertex normals shared across UV seams; without them viewers draw every triangle flat."""
    verts = np.asarray(mesh.vertices, dtype=np.float64)
    faces = np.asarray(mesh.faces)
    _, weld = np.unique(verts.astype(np.float32), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    tri = verts[faces]
    face_normals = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])  # length = area weight
    total = np.zeros((weld.max() + 1, 3))
    for corner in range(3):
        np.add.at(total, weld[faces[:, corner]], face_normals)
    normals = total[weld]
    length = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.where(length > 1e-20, normals / np.maximum(length, 1e-20), [0.0, 1.0, 0.0])
    return trimesh.Trimesh(vertices=verts, faces=faces, vertex_normals=normals, visual=mesh.visual, process=False)


def _ensure_hy3dgen_on_path() -> None:
    for p in (str(SERVER_DIR), str(HUNYUAN_DIR)):
        if Path(p).exists() and p not in sys.path:
            sys.path.insert(0, p)


def _ensure_hy3dshape_on_path() -> None:
    for p in (str(HUNYUAN21_SHAPE_DIR), str(HUNYUAN21_DIR)):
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

        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32

        if model_mode == "v21":
            _ensure_hy3dshape_on_path()
            from huggingface_hub import snapshot_download
            from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline as Hunyuan21ShapePipeline

            allow = [
                "hunyuan3d-dit-v2-1/config.yaml",
                "hunyuan3d-dit-v2-1/model.fp16.ckpt",
                "hunyuan3d-vae-v2-1/config.yaml",
                "hunyuan3d-vae-v2-1/model.fp16.ckpt",
            ]
            local_root = None
            try:
                candidate = snapshot_download(
                    repo_id="tencent/Hunyuan3D-2.1",
                    allow_patterns=allow,
                    local_files_only=True,
                )
                p_cand = Path(candidate)
                if all((p_cand / f).exists() for f in allow):
                    local_root = candidate
            except Exception:
                local_root = None

            if local_root is None:
                local_root = snapshot_download(
                    repo_id="tencent/Hunyuan3D-2.1",
                    allow_patterns=allow,
                )

            dit_dir = Path(local_root) / "hunyuan3d-dit-v2-1"
            pipe = Hunyuan21ShapePipeline.from_single_file(
                ckpt_path=str(dit_dir / "model.fp16.ckpt"),
                config_path=str(dit_dir / "config.yaml"),
                device=device,
                dtype=dtype,
                use_safetensors=False,
            )
            self._shape_pipe = pipe
            self._loaded_mode = "v21"
            return

        _ensure_hy3dgen_on_path()
        from huggingface_hub import snapshot_download
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        subfolder = MODEL_SUBFOLDERS[model_mode]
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
            for model_name in ("birefnet-general", "isnet-general-use", "u2net"):
                try:
                    self._rembg_session = new_session(model_name)
                    break
                except Exception:
                    continue
        return remove(img.convert("RGB"), session=self._rembg_session)

    @staticmethod
    def _clean_and_decimate(mesh: trimesh.Trimesh, max_faces: int) -> trimesh.Trimesh:
        import pymeshlab

        ms = pymeshlab.MeshSet()
        ms.add_mesh(
            pymeshlab.Mesh(
                vertex_matrix=np.asarray(mesh.vertices, dtype=np.float64),
                face_matrix=np.asarray(mesh.faces, dtype=np.int32),
            ),
            "generated",
        )
        ms.apply_filter("meshing_remove_duplicate_faces")
        ms.apply_filter("meshing_remove_null_faces")
        ms.apply_filter("meshing_remove_unreferenced_vertices")
        ms.apply_filter(
            "compute_selection_by_small_disconnected_components_per_face",
            nbfaceratio=0.005,
        )
        ms.apply_filter("compute_selection_transfer_face_to_vertex", inclusive=False)
        ms.apply_filter("meshing_remove_selected_vertices_and_faces")

        if max_faces > 0 and ms.current_mesh().face_number() > max_faces:
            # Remove the voxel stair-steps first, or the few remaining triangles are spent on them
            ms.apply_filter("apply_coord_taubin_smoothing", lambda_=0.5, mu=-0.53, stepsmoothnum=20)
            ms.apply_filter(
                "meshing_decimation_quadric_edge_collapse",
                targetfacenum=max_faces,
                qualitythr=0.5,
                preserveboundary=True,
                boundaryweight=3.0,
                preservenormal=True,
                preservetopology=True,
                planarquadric=True,
                planarweight=0.001,
                autoclean=True,
            )

        out = ms.current_mesh()
        return trimesh.Trimesh(
            vertices=np.asarray(out.vertex_matrix(), dtype=np.float32),
            faces=np.asarray(out.face_matrix(), dtype=np.int32),
            process=False,
        )

    def generate(
        self,
        raw_views: dict[str, bytes],
        remove_bg: bool = True,
        texture_mode: str = "ai",
        texture_size: int = 512,
        steps: int = 8,
        octree_resolution: int = 256,
        max_faces: int = 15000,
        model_mode: str = "fast",
        guidance_scale: float | None = None,
        normal_map: bool = False,
        seed: int | None = None,
    ) -> tuple[bytes, int]:
        if "front" not in raw_views:
            raise ValueError("The 'front' view image is required.")
        if model_mode not in MODEL_SUBFOLDERS:
            model_mode = "fast"
        if texture_mode not in ("ai", "project", "none"):
            texture_mode = "ai"

        if guidance_scale is None:
            if model_mode == "v21":
                guidance_scale = 5.0
            elif model_mode == "quality":
                guidance_scale = 7.5
            else:
                guidance_scale = 5.5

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
            used_seed = seed if (seed is not None and seed >= 0) else random.randint(0, 2**31 - 1)
            generator = torch.Generator(device=device).manual_seed(used_seed)
            num_chunks = 8000 if octree_resolution >= 512 else 20000

            self.stage = "generating_mesh"

            def _on_step(step_idx: int, _t, _out) -> None:
                frac = min(1.0, (step_idx + 1) / max(steps, 1))
                self.progress = 30 + int(40 * frac)

            with torch.inference_mode():
                if model_mode == "v21":
                    meshes = self._shape_pipe(
                        image=shape_views["front"],
                        num_inference_steps=steps,
                        guidance_scale=guidance_scale,
                        octree_resolution=octree_resolution,
                        num_chunks=num_chunks,
                        generator=generator,
                        mc_algo="mc",
                        output_type="trimesh",
                        callback=_on_step,
                        callback_steps=1,
                    )
                else:
                    meshes = self._shape_pipe(
                        image={SHAPE_VIEW_NAMES[k]: v for k, v in shape_views.items()},
                        num_inference_steps=steps,
                        guidance_scale=guidance_scale,
                        octree_resolution=octree_resolution,
                        num_chunks=num_chunks,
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
            mesh = self._clean_and_decimate(mesh, max_faces=max_faces)
            self.progress = 80

            if texture_mode == "ai":
                self.stage = "painting_ai"
                self.progress = 82
                self._load_paint_pipeline()
                self.progress = 86
                prompt_images = [shape_views[k] for k in ("front", "back", "left", "right") if k in shape_views]
                mesh = self._paint_pipe(mesh, image=prompt_images)
                mat = getattr(mesh.visual, "material", None)
                tex_img = (
                    getattr(mat, "baseColorTexture", None)
                    or getattr(mat, "image", None)
                    or getattr(mesh.visual, "image", None)
                )
                if tex_img is not None:
                    if tex_img.width != texture_size or tex_img.height != texture_size:
                        tex_img = tex_img.resize((texture_size, texture_size), Image.Resampling.LANCZOS)
                    normal_tex = (
                        generate_normal_map(np.asarray(tex_img.convert("RGB")))
                        if normal_map
                        else None
                    )
                    mesh.visual = trimesh.visual.TextureVisuals(
                        uv=mesh.visual.uv,
                        material=trimesh.visual.material.PBRMaterial(
                            baseColorTexture=tex_img,
                            normalTexture=normal_tex,
                            metallicFactor=0.0,
                            roughnessFactor=0.92,
                        ),
                    )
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
            glb_bytes = _with_smooth_normals(mesh).export(file_type="glb", include_normals=True)
            if isinstance(glb_bytes, str):
                glb_bytes = glb_bytes.encode("utf-8")
            self.progress = 100
            return bytes(glb_bytes), used_seed
        finally:
            self.stage = "idle"
            self.progress = 0
