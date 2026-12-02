"""FastAPI local server for multi-view Photo-to-3D generation."""

from __future__ import annotations

import asyncio
import os
import re
import time
import traceback
from typing import Optional

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
import torch

from pipeline import Local3DPipeline

app = FastAPI(title="ATR-MODELFBX Local Photo-to-3D", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Generation-Time", "X-Seed"],
)

pipeline = Local3DPipeline()
gpu_lock = asyncio.Lock()

# Browsers always send the real Origin, so other websites cannot turn the server off.
TRUSTED_ORIGIN = re.compile(r"https://atr-apps\.github\.io|http://(localhost|127\.0\.0\.1)(:\d+)?")


def _exit_process() -> None:
    time.sleep(0.3)  # let the response reach the browser
    os._exit(0)


@app.post("/shutdown")
async def shutdown(request: Request, tasks: BackgroundTasks) -> dict:
    if not TRUSTED_ORIGIN.fullmatch(request.headers.get("origin", "")):
        raise HTTPException(status_code=403, detail="Origin not allowed.")
    if gpu_lock.locked():
        raise HTTPException(status_code=409, detail="Server is generating a model.")
    tasks.add_task(_exit_process)
    return {"ok": True}


@app.get("/health")
def health() -> dict:
    cuda = torch.cuda.is_available()
    gpu_name = torch.cuda.get_device_name(0) if cuda else None
    vram_gb = (
        round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 1)
        if cuda
        else None
    )
    return {
        "ok": True,
        "cuda": cuda,
        "gpu": gpu_name,
        "vram_gb": vram_gb,
        "model": pipeline.current_model_name,
        "loaded": pipeline.is_loaded,
        "busy": gpu_lock.locked(),
        "stage": pipeline.stage,
        "progress": pipeline.progress,
    }


@app.post("/generate")
async def generate(
    front: UploadFile = File(...),
    back: Optional[UploadFile] = File(None),
    left: Optional[UploadFile] = File(None),
    right: Optional[UploadFile] = File(None),
    top: Optional[UploadFile] = File(None),
    bottom: Optional[UploadFile] = File(None),
    remove_bg: bool = Form(True),
    texture_mode: str = Form("ai"),
    normal_map: bool = Form(False),
    texture_size: int = Form(1024),
    steps: int = Form(8),
    octree_resolution: int = Form(256),
    max_faces: int = Form(15000),
    model_mode: str = Form("fast"),
    guidance_scale: Optional[float] = Form(None),
    seed: Optional[int] = Form(None),
) -> Response:
    if gpu_lock.locked():
        raise HTTPException(status_code=409, detail="Server is already generating a model.")

    raw_views: dict[str, bytes] = {"front": await front.read()}
    for name, upload in (("back", back), ("left", left), ("right", right), ("top", top), ("bottom", bottom)):
        if upload is not None:
            data = await upload.read()
            if data:
                raw_views[name] = data

    texture_size = 512 if texture_size <= 512 else 1024 if texture_size <= 1024 else 2048
    steps = max(1, min(int(steps), 50))
    octree_resolution = max(128, min(int(octree_resolution), 512))
    max_faces = max(0, min(int(max_faces), 200000))
    model_mode = model_mode if model_mode in ("fast", "quality", "v21") else "fast"
    texture_mode = texture_mode if texture_mode in ("ai", "project", "none") else "ai"
    if guidance_scale is not None:
        guidance_scale = max(1.0, min(float(guidance_scale), 15.0))

    async with gpu_lock:
        t0 = time.perf_counter()
        try:
            glb_bytes, used_seed = await run_in_threadpool(
                pipeline.generate,
                raw_views,
                remove_bg=remove_bg,
                texture_mode=texture_mode,
                texture_size=texture_size,
                steps=steps,
                octree_resolution=octree_resolution,
                max_faces=max_faces,
                model_mode=model_mode,
                guidance_scale=guidance_scale,
                normal_map=normal_map,
                seed=seed,
            )
        except Exception as exc:
            traceback.print_exc()
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        elapsed = time.perf_counter() - t0

    return Response(
        content=glb_bytes,
        media_type="model/gltf-binary",
        headers={"X-Generation-Time": f"{elapsed:.1f}", "X-Seed": str(used_seed)},
    )
