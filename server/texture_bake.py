"""Zero-compile multi-view texture baker using xatlas + OpenCV + NumPy."""

from __future__ import annotations

import cv2
import numpy as np
from PIL import Image
import trimesh
import xatlas


# Canonical Y-up orthographic camera directions:
# Each entry maps view name -> (right_axis, up_axis, view_dir_toward_camera)
VIEW_AXES: dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]] = {
    "front": (
        np.array([1.0, 0.0, 0.0], dtype=np.float32),
        np.array([0.0, 1.0, 0.0], dtype=np.float32),
        np.array([0.0, 0.0, 1.0], dtype=np.float32),
    ),
    "back": (
        np.array([-1.0, 0.0, 0.0], dtype=np.float32),
        np.array([0.0, 1.0, 0.0], dtype=np.float32),
        np.array([0.0, 0.0, -1.0], dtype=np.float32),
    ),
    "left": (
        np.array([0.0, 0.0, 1.0], dtype=np.float32),
        np.array([0.0, 1.0, 0.0], dtype=np.float32),
        np.array([-1.0, 0.0, 0.0], dtype=np.float32),
    ),
    "right": (
        np.array([0.0, 0.0, -1.0], dtype=np.float32),
        np.array([0.0, 1.0, 0.0], dtype=np.float32),
        np.array([1.0, 0.0, 0.0], dtype=np.float32),
    ),
    "top": (
        np.array([1.0, 0.0, 0.0], dtype=np.float32),
        np.array([0.0, 0.0, -1.0], dtype=np.float32),
        np.array([0.0, 1.0, 0.0], dtype=np.float32),
    ),
    "bottom": (
        np.array([1.0, 0.0, 0.0], dtype=np.float32),
        np.array([0.0, 0.0, 1.0], dtype=np.float32),
        np.array([0.0, -1.0, 0.0], dtype=np.float32),
    ),
}


def generate_normal_map(tex_rgb: np.ndarray, strength: float = 0.55) -> Image.Image:
    """Generate a subtle tangent-space normal map from texture luminance gradients."""
    gray = cv2.cvtColor(tex_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gray = cv2.GaussianBlur(gray, (3, 3), 0.7)
    dx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3) * strength
    dy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3) * strength
    nx = -dx
    ny = -dy
    nz = np.ones_like(gray, dtype=np.float32)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    n_rgb = np.stack(
        [
            ((nx / norm) * 0.5 + 0.5) * 255.0,
            ((ny / norm) * 0.5 + 0.5) * 255.0,
            ((nz / norm) * 0.5 + 0.5) * 255.0,
        ],
        axis=-1,
    )
    return Image.fromarray(np.clip(n_rgb, 0.0, 255.0).astype(np.uint8), mode="RGB")


def _crop_foreground_rgba(img: Image.Image) -> np.ndarray:
    """Return RGBA uint8 array cropped tightly around non-transparent pixels with 3px edge erosion."""
    rgba = np.asarray(img.convert("RGBA"), dtype=np.uint8).copy()
    alpha = rgba[:, :, 3]
    ys, xs = np.where(alpha > 20)
    if len(xs) == 0 or len(ys) == 0:
        return rgba
    cropped = rgba[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    # Erode alpha slightly to avoid silhouette edge-bleeding from background
    kernel = np.ones((5, 5), dtype=np.uint8)
    eroded = cv2.erode(cropped[:, :, 3], kernel, iterations=1)
    cropped[:, :, 3] = np.where(eroded > 128, cropped[:, :, 3], 0)
    return cropped


def _rasterize_triangle_ids(
    pts_2d: np.ndarray,
    faces: np.ndarray,
    width: int,
    height: int,
    order: np.ndarray | None = None,
) -> np.ndarray:
    """Rasterize triangle indices (+1, 0 = empty) into an int32 map using 24-bit BGR encoding."""
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    tri_pts = np.round(pts_2d[faces]).astype(np.int32)

    if order is None:
        order = np.arange(len(faces))

    for idx in order:
        val = int(idx) + 1
        color = (val & 0xFF, (val >> 8) & 0xFF, (val >> 16) & 0xFF)
        cv2.fillConvexPoly(canvas, tri_pts[idx], color, lineType=cv2.LINE_8)

    tri_id_map = (
        canvas[:, :, 0].astype(np.int32)
        | (canvas[:, :, 1].astype(np.int32) << 8)
        | (canvas[:, :, 2].astype(np.int32) << 16)
    )
    return tri_id_map


def _barycentric_coords(
    px: np.ndarray,
    py: np.ndarray,
    a: np.ndarray,
    b: np.ndarray,
    c: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute vectorized barycentric coordinates (w0, w1, w2) for points (px, py)."""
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

    degenerate = np.abs(denom) <= 1e-10
    if np.any(degenerate):
        u[degenerate] = 1.0 / 3.0
        v[degenerate] = 1.0 / 3.0
        w[degenerate] = 1.0 / 3.0

    return u, v, w


def _sample_bilinear_rgba(img: np.ndarray, u: np.ndarray, v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bilinearly sample RGBA image at normalized coordinates u, v in [0, 1]."""
    h, w = img.shape[:2]
    x = np.clip(u * (w - 1), 0.0, w - 1.001)
    y = np.clip(v * (h - 1), 0.0, h - 1.001)

    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)

    fx = (x - x0)[:, None]
    fy = (y - y0)[:, None]

    c00 = img[y0, x0].astype(np.float32)
    c10 = img[y0, x1].astype(np.float32)
    c01 = img[y1, x0].astype(np.float32)
    c11 = img[y1, x1].astype(np.float32)

    interp = (
        c00 * (1.0 - fx) * (1.0 - fy)
        + c10 * fx * (1.0 - fy)
        + c01 * (1.0 - fx) * fy
        + c11 * fx * fy
    )
    return interp[:, :3], interp[:, 3]


def bake_multiview_texture(
    mesh: trimesh.Trimesh,
    views: dict[str, Image.Image],
    texture_size: int = 1024,
    zbuf_size: int = 1024,
    normal_map: bool = False,
) -> trimesh.Trimesh:
    """UV-unwrap a mesh with xatlas and project multi-view images onto its texture."""
    if not views:
        return mesh

    raw_verts = np.asarray(mesh.vertices, dtype=np.float32)
    raw_faces = np.asarray(mesh.faces, dtype=np.uint32)

    vmapping, indices, uvs = xatlas.parametrize(raw_verts, raw_faces)
    verts = raw_verts[vmapping].astype(np.float32)
    faces = np.asarray(indices, dtype=np.int32)
    uvs = np.asarray(uvs, dtype=np.float32)

    unwrapped = trimesh.Trimesh(vertices=verts, faces=faces, process=False)
    v_normals = np.asarray(unwrapped.vertex_normals, dtype=np.float32)

    # Map UV [0, 1] to texture pixel coordinates (Y=0 at top)
    uv_px = np.empty_like(uvs)
    uv_px[:, 0] = uvs[:, 0] * (texture_size - 1)
    uv_px[:, 1] = (1.0 - uvs[:, 1]) * (texture_size - 1)

    tri_id_map = _rasterize_triangle_ids(uv_px, faces, texture_size, texture_size)
    valid_mask = tri_id_map > 0
    ys, xs = np.where(valid_mask)
    if len(xs) == 0:
        return unwrapped

    tids = tri_id_map[ys, xs] - 1
    f_tids = faces[tids]
    w0, w1, w2 = _barycentric_coords(
        xs.astype(np.float32),
        ys.astype(np.float32),
        uv_px[f_tids[:, 0]],
        uv_px[f_tids[:, 1]],
        uv_px[f_tids[:, 2]],
    )

    texel_pos = (
        verts[f_tids[:, 0]] * w0[:, None]
        + verts[f_tids[:, 1]] * w1[:, None]
        + verts[f_tids[:, 2]] * w2[:, None]
    )
    texel_norm = (
        v_normals[f_tids[:, 0]] * w0[:, None]
        + v_normals[f_tids[:, 1]] * w1[:, None]
        + v_normals[f_tids[:, 2]] * w2[:, None]
    )
    n_len = np.linalg.norm(texel_norm, axis=1, keepdims=True)
    texel_norm = texel_norm / np.maximum(n_len, 1e-8)

    view_samples: list[tuple[np.ndarray, np.ndarray, np.ndarray]] = []

    for view_name, pil_img in views.items():
        axes = VIEW_AXES.get(view_name)
        if axes is None or pil_img is None:
            continue

        right_ax, up_ax, cam_dir = axes
        rgba_crop = _crop_foreground_rgba(pil_img)

        # Project mesh vertices into view coordinates
        vx = verts @ right_ax
        vy = verts @ up_ax
        vz = verts @ cam_dir

        x_min, x_max = float(vx.min()), float(vx.max())
        y_min, y_max = float(vy.min()), float(vy.max())
        z_span = max(float(vz.max() - vz.min()), 1e-4)
        dx = max(x_max - x_min, 1e-4)
        dy = max(y_max - y_min, 1e-4)

        # Build per-view frontmost depth buffer (sort triangles back-to-front)
        tri_z_mean = vz[faces].mean(axis=1)
        order = np.argsort(tri_z_mean)  # ascending = far to near
        proj_px = np.stack(
            [
                ((vx - x_min) / dx) * (zbuf_size - 1),
                (1.0 - (vy - y_min) / dy) * (zbuf_size - 1),
            ],
            axis=1,
        ).astype(np.float32)

        z_tri_map = _rasterize_triangle_ids(proj_px, faces, zbuf_size, zbuf_size, order=order)
        zy, zx = np.where(z_tri_map > 0)
        z_buffer = np.full((zbuf_size, zbuf_size), -1e9, dtype=np.float32)
        if len(zx) > 0:
            ztids = z_tri_map[zy, zx] - 1
            zf = faces[ztids]
            zw0, zw1, zw2 = _barycentric_coords(
                zx.astype(np.float32),
                zy.astype(np.float32),
                proj_px[zf[:, 0]],
                proj_px[zf[:, 1]],
                proj_px[zf[:, 2]],
            )
            z_buffer[zy, zx] = vz[zf[:, 0]] * zw0 + vz[zf[:, 1]] * zw1 + vz[zf[:, 2]] * zw2

        # Project valid UV texels into this view
        tx = texel_pos @ right_ax
        ty = texel_pos @ up_ax
        tz = texel_pos @ cam_dir
        tnz = texel_norm @ cam_dir

        u_view = (tx - x_min) / dx
        v_view = 1.0 - (ty - y_min) / dy

        zpx = np.clip(np.round(u_view * (zbuf_size - 1)).astype(np.int32), 0, zbuf_size - 1)
        zpy = np.clip(np.round(v_view * (zbuf_size - 1)).astype(np.int32), 0, zbuf_size - 1)
        front_z = z_buffer[zpy, zpx]

        visible = (tnz > 0.25) & (tz >= front_z - 0.02 * z_span)
        vis_idx = np.where(visible)[0]
        if len(vis_idx) == 0:
            continue

        rgb, alpha = _sample_bilinear_rgba(rgba_crop, u_view[vis_idx], v_view[vis_idx])
        fg = alpha > 160.0
        if not np.any(fg):
            continue

        sel = vis_idx[fg]
        w = np.power(np.clip(tnz[sel], 0.0, 1.0), 8.0)
        view_samples.append((sel, rgb[fg], w))

    # Dominant-view blending: keep only views within 35% of the best view weight per texel
    max_w = np.zeros(len(xs), dtype=np.float32)
    for sel, _rgb, w in view_samples:
        np.maximum.at(max_w, sel, w)

    accum_rgb = np.zeros((len(xs), 3), dtype=np.float32)
    accum_w = np.zeros(len(xs), dtype=np.float32)
    for sel, rgb, w in view_samples:
        keep = w >= (0.35 * max_w[sel])
        if np.any(keep):
            ksel = sel[keep]
            kw = w[keep]
            accum_rgb[ksel] += rgb[keep] * kw[:, None]
            accum_w[ksel] += kw

    tex_rgb = np.zeros((texture_size, texture_size, 3), dtype=np.uint8)
    painted = accum_w > 1e-5

    if np.any(painted):
        colors = np.clip(accum_rgb[painted] / accum_w[painted, None], 0.0, 255.0).astype(np.uint8)
        tex_rgb[ys[painted], xs[painted]] = colors
    else:
        tex_rgb[:] = 200

    # Inpaint unpainted UV texels (occluded regions + island margins)
    missing_mask = np.ones((texture_size, texture_size), dtype=np.uint8) * 255
    missing_mask[ys[painted], xs[painted]] = 0

    if np.any(missing_mask) and np.any(painted):
        tex_bgr = cv2.cvtColor(tex_rgb, cv2.COLOR_RGB2BGR)
        inpainted_bgr = cv2.inpaint(tex_bgr, missing_mask, inpaintRadius=6, flags=cv2.INPAINT_TELEA)
        tex_rgb = cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB)

    tex_img = Image.fromarray(tex_rgb, mode="RGB")
    normal_img = generate_normal_map(tex_rgb) if normal_map else None
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=tex_img,
        normalTexture=normal_img,
        metallicFactor=0.0,
        roughnessFactor=0.92,
    )
    unwrapped.visual = trimesh.visual.TextureVisuals(uv=uvs, material=material)
    return unwrapped
