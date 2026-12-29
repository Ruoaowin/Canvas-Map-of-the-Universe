//! Vel local raster document, v1. No filesystem, network or executable access.
mod blend;
mod bundle;
mod psblend;
mod registry;
use blend::BlendMode;
use serde_json::{json, Value};
mod pcraft;
use std::{io::Cursor, sync::Arc};
#[cfg(not(test))]
mod napi;
type Result<T> = std::result::Result<T, &'static str>;
const MAX_PIXELS: usize = 4_194_304;
const MAX_DOC: usize = 72 * 1024 * 1024;
const MAGIC: &[u8; 8] = b"VELR001\0";
#[derive(Clone)]
struct Mask {
    enabled: bool,
    linked: bool,
    values: Arc<Vec<u8>>,
}
#[derive(Clone)]
struct Layer {
    blend: BlendMode,
    mask: Option<Mask>,
    name: String,
    opacity: f64,
    id: u32,
    visible: bool,
    pixels: Arc<Vec<u8>>,
}
#[derive(Clone)]
struct Scene {
    selection: Option<Arc<Vec<u8>>>,
    layers: Vec<Layer>,
    active: usize,
}
// MIT: doc/src/lib.rs:1503-1518, flat layers; see NOTICE-S3.txt
impl Scene {
    /// Name for a copy of a layer named `name`, unique in the document: "Layer 1 copy", then
    /// "Layer 1 copy 2", "Layer 1 copy 3"… A name that already ends in "copy" (or "copy N") is
    /// numbered from its root rather than growing another "copy".
    pub fn copy_name(&self, name: &str) -> String {
        let root = match name.rsplit_once(" copy") {
            Some((root, rest))
                if rest.is_empty()
                    || rest.strip_prefix(' ').is_some_and(|n| {
                        !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())
                    }) =>
            {
                root
            }
            _ => name,
        };
        let names: std::collections::HashSet<&str> =
            self.layers.iter().map(|l| l.name.as_str()).collect();
        let first = format!("{root} copy");
        if !names.contains(first.as_str()) {
            return first;
        }
        // At most `names.len() + 1` candidates are needed, so the search always succeeds.
        (2..=names.len() + 2)
            .map(|n| format!("{root} copy {n}"))
            .find(|n| !names.contains(n.as_str()))
            .unwrap_or(first)
    }
}
struct Editor {
    tool: &'static str,
    answer: Value,
    original_doc: Option<serde_json::Value>,
    width: u32,
    height: u32,
    meta: Vec<u8>,
    scene: Scene,
    undo: Vec<Scene>,
    redo: Vec<Scene>,
    preview: Option<Scene>,
    next: u32,
    rev: u32,
}
fn size(w: u32, h: u32) -> Result<usize> {
    let n = (w as usize).checked_mul(h as usize).ok_or("尺寸溢出")?;
    if n == 0 || w > 16384 || h > 16384 || n > MAX_PIXELS {
        return Err("本阶段仅支持 419 万像素以内的 PNG");
    };
    Ok(n * 4)
}
fn take<'a>(buf: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    if n > buf.len() {
        return Err("分层文档或 PNG 已截断");
    };
    let (a, b) = buf.split_at(n);
    *buf = b;
    Ok(a)
}
fn num(buf: &mut &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(take(buf, 4)?.try_into().unwrap()))
}
fn put(dst: &mut Vec<u8>, n: u32) {
    dst.extend(n.to_le_bytes())
}
// Preserve profile / physical dimensions / EXIF and text as exact PNG chunks, never re-interpret text.
fn metadata(mut data: &[u8], chunks_only: bool) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    if !chunks_only && take(&mut data, 8)? != b"\x89PNG\r\n\x1a\n" {
        return Err("仅支持 PNG 原件");
    }
    while !data.is_empty() {
        let p = data;
        let n = u32::from_be_bytes(take(&mut data, 4)?.try_into().unwrap()) as usize;
        let tag = take(&mut data, 4)?;
        take(&mut data, n)?;
        let crc = take(&mut data, 4)?;
        if crc != crc32fast::hash(&p[4..8 + n]).to_be_bytes() {
            return Err("PNG 数据校验失败");
        }
        if matches!(tag, b"acTL" | b"fcTL" | b"fdAT" | b"tRNS") {
            return Err("暂不支持动画或透明色键 PNG");
        }
        if matches!(
            tag,
            b"iCCP" | b"sRGB" | b"gAMA" | b"cHRM" | b"pHYs" | b"eXIf" | b"tEXt" | b"iTXt" | b"zTXt"
        ) {
            if out.len() + n + 12 > 2_097_152 {
                return Err("元数据过大");
            };
            out.extend(&p[..12 + n])
        } else if chunks_only {
            return Err("文档元数据无效");
        }
        if tag == b"IEND" {
            if n != 0 || !data.is_empty() {
                return Err("PNG 尾部异常");
            };
            return Ok(out);
        }
    }
    if chunks_only {
        Ok(out)
    } else {
        Err("文件不完整")
    }
}
impl Editor {
    fn open(data: &[u8]) -> Result<Self> {
        let meta = metadata(data, false)?;
        let decoder =
            png::Decoder::new_with_limits(Cursor::new(data), png::Limits { bytes: 48 << 20 });
        let mut reader = decoder.read_info().map_err(|_| "PNG 无法解码")?;
        let i = reader.info();
        let (w, h) = (i.width, i.height);
        let len = size(w, h)?;
        if i.bit_depth != png::BitDepth::Eight
            || !matches!(i.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
        {
            return Err("此版本仅编辑 RGB / RGBA 8 位 PNG 原件");
        }
        let mut rgba = vec![0; len];
        let info = reader.next_frame(&mut rgba).map_err(|_| "PNG 像素损坏")?;
        if info.color_type == png::ColorType::Rgb {
            for k in (0..len / 4).rev() {
                rgba.copy_within(3 * k..3 * k + 3, 4 * k);
                rgba[4 * k + 3] = 255;
            }
        }
        Ok(Self::new(
            w,
            h,
            meta,
            Scene {
                selection: None,
                layers: vec![Layer {
                    id: 1,
                    name: "Layer 0".into(),
                    opacity: 1.0,
                    mask: None,
                    blend: BlendMode::Normal,
                    visible: true,
                    pixels: Arc::new(rgba),
                }],
                active: 0,
            },
            2,
        ))
    }
    fn new(width: u32, height: u32, meta: Vec<u8>, scene: Scene, next: u32) -> Self {
        Self {
            original_doc: None,
            tool: "tools.select.rectMarquee",
            answer: Value::Null,
            width,
            height,
            meta,
            scene,
            undo: vec![],
            redo: vec![],
            preview: None,
            next,
            rev: 0,
        }
    }
    fn load(mut buf: &[u8]) -> Result<Self> {
        if buf.len() > MAX_DOC || take(&mut buf, 8)? != MAGIC {
            return Err("分层文档版本无效");
        }
        let w = num(&mut buf)?;
        let h = num(&mut buf)?;
        let len = size(w, h)?;
        let count = num(&mut buf)? as usize;
        let active = num(&mut buf)? as usize;
        let next = num(&mut buf)?;
        let n = num(&mut buf)? as usize;
        if count == 0 || count > 4 || active >= count || n > 2_097_152 || next != count as u32 + 1 {
            return Err("分层文档结构无效");
        }
        let meta = metadata(take(&mut buf, n)?, true)?;
        let mut layers = vec![];
        for id in 1..=count as u32 {
            if num(&mut buf)? != id {
                return Err("图层顺序无效");
            };
            let v = num(&mut buf)?;
            if v > 1 {
                return Err("可见性无效");
            };
            layers.push(Layer {
                id,
                visible: v == 1,
                name: format!("Layer {}", id - 1),
                opacity: 1.0,
                mask: None,
                blend: BlendMode::Normal,
                pixels: Arc::new(take(&mut buf, len)?.to_vec()),
            })
        }
        if !buf.is_empty() {
            return Err("分层文档尾部异常");
        };
        Ok(Self::new(
            w,
            h,
            meta,
            Scene {
                selection: None,
                layers,
                active,
            },
            next,
        ))
    }
    #[cfg(test)]
    fn encode(&self) -> Result<Vec<u8>> {
        if self.preview.is_some() {
            return Err("请先应用或取消预览");
        };
        let mut out = MAGIC.to_vec();
        let s = &self.scene;
        for v in [
            self.width,
            self.height,
            s.layers.len() as u32,
            s.active as u32,
            self.next,
            self.meta.len() as u32,
        ] {
            put(&mut out, v)
        }
        out.extend(&self.meta);
        for l in &s.layers {
            put(&mut out, l.id);
            put(&mut out, l.visible as u32);
            out.extend(l.pixels.as_slice())
        }
        Ok(out)
    }
    fn push(&mut self, s: Scene) {
        self.undo.push(std::mem::replace(&mut self.scene, s));
        if self.undo.len() > 8 {
            self.undo.remove(0);
        }
        self.redo.clear();
        self.rev += 1;
    }
    fn command(&mut self, op: u8) -> Result<()> {
        if self.preview.is_some() && !matches!(op, 4 | 5 | 0) {
            return Err("请先应用或取消预览");
        }
        match op {
            0 => (),
            11 => {
                self.command(3)?;
                self.command(4)?;
            }
            3 => {
                let mut s = self.scene.clone();
                let l = &mut s.layers[s.active];
                if s.selection.is_some() {
                    return Err("请先取消选区再反相");
                }
                if !l.visible {
                    return Err("请先显示选中的图层");
                };
                for px in Arc::make_mut(&mut l.pixels).chunks_exact_mut(4) {
                    if px[3] != 0 {
                        for v in &mut px[..3] {
                            *v = 255 - *v;
                        }
                    }
                }
                self.preview = Some(s)
            }
            4 => {
                let s = self.preview.take().ok_or("没有预览")?;
                self.push(s)
            }
            5 => self.preview = None,
            6 | 7 => {
                let (from, to) = if op == 6 {
                    (&mut self.undo, &mut self.redo)
                } else {
                    (&mut self.redo, &mut self.undo)
                };
                let s = from.pop().ok_or("没有可用历史")?;
                to.push(std::mem::replace(&mut self.scene, s));
                self.next = self.scene.layers.iter().map(|l| l.id).max().unwrap() + 1;
                self.rev += 1;
            }
            8 => {
                let mut s = self.scene.clone();
                if s.layers.len() >= 4 {
                    return Err("此版本最多四个图层");
                };
                let mut l = s.layers[s.active].clone();
                l.id = self.next;
                l.name = s.copy_name(&l.name);
                if l.name.len() > 512 {
                    return Err("副本名称超限");
                }
                self.next += 1;
                s.active = s.layers.len();
                s.layers.push(l);
                self.push(s)
            }
            9 => {
                let mut s = self.scene.clone();
                let l = &mut s.layers[s.active];
                l.visible = !l.visible;
                self.push(s)
            }
            32..=132 => {
                let mut s = self.scene.clone();
                s.layers[s.active].opacity = f64::from(op - 32) / 100.0;
                self.push(s)
            }
            16..=19 => {
                let idx = (op - 16) as usize;
                if idx >= self.scene.layers.len() {
                    return Err("图层不存在");
                };
                self.scene.active = idx;
            }
            _ => return Err("不支持的编辑操作"),
        }
        Ok(())
    }
    fn sample_at(s: &Scene, i: usize) -> [f32; 4] {
        let mut accum = [0.0; 4];
        for layer in s.layers.iter().filter(|l| l.visible) {
            let rgba = std::array::from_fn(|channel| layer.pixels[4 * i + channel] as f32 / 255.0);
            let coverage = layer
                .mask
                .as_ref()
                .filter(|m| m.enabled)
                .map_or(1.0, |m| m.values[i] as f32 / 255.0);
            accum = psblend::composite(layer.blend, accum, rgba, layer.opacity as f32 * coverage);
        }
        accum
    }
    fn flatten(&self) -> Vec<u8> {
        let s = self.preview.as_ref().unwrap_or(&self.scene);
        if s.layers.len() == 1
            && s.layers[0].visible
            && s.layers[0].opacity == 1.0
            && s.layers[0].mask.is_none()
        {
            return s.layers[0].pixels.as_ref().clone();
        }
        let mut dst = vec![0; self.width as usize * self.height as usize * 4];
        // Keep the straight-alpha composite in f32 until final export. No intermediate byte rounding.
        for (i, pixel) in dst.chunks_exact_mut(4).enumerate() {
            let accum = Self::sample_at(s, i);
            pixel.copy_from_slice(&accum.map(|x| (x * 255.0).round() as u8));
        }
        dst
    }
    fn render(&self) -> Result<Vec<u8>> {
        let mut bytes = vec![];
        let mut enc = png::Encoder::new(&mut bytes, self.width, self.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        {
            let mut w = enc.write_header().map_err(|_| "PNG header")?;
            w.write_image_data(&self.flatten())
                .map_err(|_| "PNG 输出失败")?;
            w.finish().map_err(|_| "PNG 结束失败")?;
        }
        bytes.splice(33..33, self.meta.iter().copied());
        Ok(bytes)
    }
    fn reply(&self, save: bool) -> Result<Vec<u8>> {
        let s = self.preview.as_ref().unwrap_or(&self.scene);
        let mut v = vec![
            1,
            s.active as u8,
            s.layers.len() as u8,
            self.preview.is_some() as u8,
            self.undo.len() as u8,
            self.redo.len() as u8,
            s.layers
                .iter()
                .enumerate()
                .fold(0, |m, (i, l)| m | ((l.visible as u8) << i)),
            1,
        ];
        let bytes = self.render()?;
        for n in [self.width, self.height, self.rev, bytes.len() as u32] {
            put(&mut v, n)
        }
        v.extend(&bytes);
        if save {
            v.extend(self.to_pc(&bytes)?)
        } else {
            let layers=s.layers.iter().map(|l|json!({"id":l.id,"name":l.name,"opacity":l.opacity,"blend":l.blend.key(),"mask":l.mask.as_ref().map(|m|json!({"enabled":m.enabled,"linked":m.linked}))})).collect::<Vec<_>>();
            let state = json!({"layers":layers,"selection":s.selection.is_some(),"tool":self.tool,"commands":registry::list(self),"result":self.answer});
            v.extend(serde_json::to_vec(&state).map_err(|_| "状态序列化失败")?)
        }
        Ok(v)
    }
}
fn dispatch(session: &mut Option<Editor>, req: &[u8]) -> Result<Vec<u8>> {
    let (&op, body) = req.split_first().ok_or("空请求")?;
    if let Some(e) = session.as_mut() {
        e.answer = Value::Null;
    }
    if op == 13 {
        let e = session.as_mut().ok_or("E_NO_DOCUMENT")?;
        e.answer = registry::execute(e, body)?;
    } else if op == 12 {
        *session = Some(Editor::from_pc(body)?);
    } else if op == 1 || op == 2 {
        *session = Some(if op == 1 {
            Editor::open(body)?
        } else {
            Editor::load(body)?
        })
    } else if op != 10 {
        session.as_mut().ok_or("会话已关闭")?.command(op)?
    }
    session.as_ref().ok_or("会话已关闭")?.reply(op == 10)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Editor {
        Editor::new(
            2,
            1,
            vec![],
            Scene {
                selection: None,
                active: 0,
                layers: vec![Layer {
                    id: 1,
                    name: "Layer 0".into(),
                    opacity: 1.0,
                    mask: None,
                    blend: BlendMode::Normal,
                    visible: true,
                    pixels: Arc::new(vec![23, 44, 55, 0, 1, 128, 255, 127]),
                }],
            },
            2,
        )
    }
    #[test]
    fn selection_fill_and_pencil_color() {
        let mut e = sample();
        let original = e.flatten();
        registry::execute(&mut e, br#"{"id":"select.rect","params":{"x":0,"y":0,"width":1,"height":1}}"#).unwrap();
        registry::execute(&mut e, br#"{"id":"vel.fillPixels","params":{"color":[33,44,55]}}"#).unwrap();
        assert_eq!(e.flatten(), [33,44,55,255,1,128,255,127]);
        e.command(6).unwrap();
        assert_eq!(e.flatten(),original);
        registry::execute(&mut e, br#"{"id":"select.deselect","params":{}}"#).unwrap();
        registry::execute(&mut e, br#"{"id":"tools.select.pencil","params":{}}"#).unwrap();
        registry::execute(&mut e, br#"{"id":"vel.pencil","params":{"points":[{"x":1,"y":0}],"color":[5,6,7]}}"#).unwrap();
        assert_eq!(e.flatten(), [23,44,55,0,5,6,7,255]);
        assert!(registry::execute(&mut e, br#"{"id":"vel.fillPixels","params":{"color":[256,0,0]}}"#).is_err());
    }
    #[test]
    fn preview_history() {
        let mut e = sample();
        let original = e.flatten();
        e.command(3).unwrap();
        assert!(e.encode().is_err());
        assert_eq!(e.flatten(), [23, 44, 55, 0, 254, 127, 0, 127]);
        e.command(5).unwrap();
        assert_eq!(original, e.flatten());
        assert!(e.undo.is_empty());
        e.command(3).unwrap();
        e.command(4).unwrap();
        e.command(6).unwrap();
        assert_eq!(original, e.flatten());
        e.command(7).unwrap();
        assert_ne!(original, e.flatten())
    }
    #[test]
    fn serial() {
        let mut e = sample();
        e.command(8).unwrap();
        e.command(3).unwrap();
        e.command(4).unwrap();
        let data = e.encode().unwrap();
        for n in 0..data.len() {
            assert!(Editor::load(&data[..n]).is_err())
        }
        let mut t = Editor::load(&data).unwrap();
        assert_eq!(e.flatten(), t.flatten());
        t.command(9).unwrap();
        assert_ne!(e.flatten(), t.flatten());
        assert_eq!(t.scene.layers.len(), 2);
        assert_eq!(t.scene.layers[1].pixels[4], 254)
    }
    #[test]
    fn invalid() {
        assert!(Editor::open(b"x").is_err());
        assert!(size(5000, 5000).is_err());
        assert!(dispatch(&mut None, &[8]).is_err());
        let mut e = sample();
        for _ in 0..3 {
            e.command(8).unwrap()
        }
        assert!(e.command(8).is_err());
        e.command(6).unwrap();
        e.command(8).unwrap();
        assert!(e.redo.is_empty());
        assert!(Editor::load(&e.encode().unwrap()).is_ok())
    }
}
