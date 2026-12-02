"""Zero-compile drop-in replacement for Hunyuan3D's custom_rasterizer using OpenCV + NumPy + PyTorch."""

from __future__ import annotations

import cv2
import numpy as np
import torch


def _rasterize_triangle_ids(
    pts_2d: np.ndarray,
    faces: np.ndarray,
    width: int,
    height: int,
    order: np.ndarray,
) -> np.ndarray:
    """Rasterize triangle indices (+1, 0 = empty) into an int32 map using 24-bit BGR encoding."""
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    tri_pts = np.round(pts_2d[faces]).astype(np.int32)

    for idx in order:
        val = int(idx) + 1
        color = (val & 0xFF, (val >> 8) & 0xFF, (val >> 16) & 0xFF)
        cv2.fillConvexPoly(canvas, tri_pts[idx], color, lineType=cv2.LINE_8)

    return (
        canvas[:, :, 0].astype(np.int32)
        | (canvas[:, :, 1].astype(np.int32) << 8)
        | (canvas[:, :, 2].astype(np.int32) << 16)
    )


def _barycentric_2d(
    px: np.ndarray,
    py: np.ndarray,
    a: np.ndarray,
    b: np.ndarray,
    c: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    v0x = b[:, 0] - a[:, 0]
    v0y = b[:, 1] - a[:, 1]
    v1x = c[:, 0] - a[:, 0]
    v1y = c[:, 1] - a[:, 1]
    v2x = px - a[:, 0]
    v2y = py - a[:, 1]

    denom = v0x * v1y - v1x * v0y
    safe = np.where(np.abs(denom) > 1e-10, denom, 1.0)
    v = (v2x * v1y - v1x * v2y) / safe
    w = (v0x * v2y - v2x * v0y) / safe
    u = 1.0 - v - w

    deg = np.abs(denom) <= 1e-10
    if np.any(deg):
        u[deg] = 1.0 / 3.0
        v[deg] = 1.0 / 3.0
        w[deg] = 1.0 / 3.0

    return u, v, w


def rasterize(
    pos: torch.Tensor,
    tri: torch.Tensor,
    resolution: list[int] | tuple[int, int],
    clamp_depth: torch.Tensor | None = None,
    use_depth_prior: int = 0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Drop-in replacement for custom_rasterizer.rasterize(pos, tri, resolution)."""
    device = pos.device
    h, w = int(resolution[0]), int(resolution[1])

    v_clip = pos[0].detach().float().cpu().numpy()  # (V, 4)
    faces = tri.detach().long().cpu().numpy()  # (F, 3)

    w_clip = np.where(np.abs(v_clip[:, 3]) > 1e-8, v_clip[:, 3], 1e-8)
    ndc_x = v_clip[:, 0] / w_clip
    ndc_y = v_clip[:, 1] / w_clip
    ndc_z = v_clip[:, 2] / w_clip

    # Match rasterizer_gpu.cu screen mapping:
    # x = (vx/w * 0.5 + 0.5) * (width - 1), y = (0.5 + 0.5 * vy/w) * (height - 1)
    scr_x = (ndc_x * 0.5 + 0.5) * (w - 1)
    scr_y = (ndc_y * 0.5 + 0.5) * (h - 1)
    pts_2d = np.stack([scr_x, scr_y], axis=1).astype(np.float32)

    # Sort back-to-front (largest ndc_z first so smallest ndc_z overwrites on top)
    tri_z_mean = ndc_z[faces].mean(axis=1)
    order = np.argsort(-tri_z_mean)

    tri_id_map = _rasterize_triangle_ids(pts_2d, faces, w, h, order)

    findices_np = tri_id_map.astype(np.int32)
    bary_np = np.zeros((h, w, 3), dtype=np.float32)

    ys, xs = np.where(findices_np > 0)
    if len(xs) > 0:
        f_idx = findices_np[ys, xs] - 1
        f_verts = faces[f_idx]
        b0, b1, b2 = _barycentric_2d(
            xs.astype(np.float32),
            ys.astype(np.float32),
            pts_2d[f_verts[:, 0]],
            pts_2d[f_verts[:, 1]],
            pts_2d[f_verts[:, 2]],
        )
        # Perspective-correct barycentrics
        inv_w0 = 1.0 / w_clip[f_verts[:, 0]]
        inv_w1 = 1.0 / w_clip[f_verts[:, 1]]
        inv_w2 = 1.0 / w_clip[f_verts[:, 2]]
        pb0 = b0 * inv_w0
        pb1 = b1 * inv_w1
        pb2 = b2 * inv_w2
        pb_sum = pb0 + pb1 + pb2
        pb_sum = np.where(np.abs(pb_sum) > 1e-10, pb_sum, 1.0)
        bary_np[ys, xs, 0] = pb0 / pb_sum
        bary_np[ys, xs, 1] = pb1 / pb_sum
        bary_np[ys, xs, 2] = pb2 / pb_sum

    findices_t = torch.from_numpy(findices_np).to(device=device, dtype=torch.int32)
    bary_t = torch.from_numpy(bary_np).to(device=device, dtype=torch.float32)
    return findices_t, bary_t


def interpolate(
    col: torch.Tensor,
    findices: torch.Tensor,
    barycentric: torch.Tensor,
    tri: torch.Tensor,
) -> torch.Tensor:
    """Drop-in replacement for custom_rasterizer.interpolate."""
    f = findices - 1 + (findices == 0).to(findices.dtype)
    vcol = col[0, tri.long()[f.long()]]
    result = barycentric.view(*barycentric.shape, 1) * vcol
    result = torch.sum(result, dim=-2)
    return result.view(1, *result.shape)
