// PhotoCraft v0.24.6, 3d66f4ef4448acd3ff969884df052d4b8cacf2f7. MIT.
// Copyright (c) 2026 ArtCraft Team and the PhotoCraft contributors.
// Scalar kernels extracted for the local compositor; see desktop/licenses/PhotoCraft-normal.txt.
#[inline]
pub(crate) fn composite_normal_rgb(backdrop: [f32; 4], source: [f32; 4], opacity: f32) -> [f32; 4] {
    let ab = backdrop[3];
    let as_ = source[3] * opacity;
    if as_ <= 0.0 {
        return backdrop;
    }
    let ao = as_ + ab * (1.0 - as_);
    normal_rgb(backdrop, source, as_, ao)
}
#[inline]
fn normal_rgb(backdrop: [f32; 4], source: [f32; 4], as_: f32, ao: f32) -> [f32; 4] {
    // B(Cb, Cs) = Cs. Keep the scalar composite's operation order and straight alpha.
    if ao <= 0.0 {
        return [0.0; 4];
    }
    let kb = backdrop[3] * (1.0 - as_);
    let inv = 1.0 / ao;
    [
        (kb * backdrop[0] + as_ * source[0]) * inv,
        (kb * backdrop[1] + as_ * source[1]) * inv,
        (kb * backdrop[2] + as_ * source[2]) * inv,
        ao,
    ]
}
