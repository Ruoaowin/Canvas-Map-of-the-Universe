//! PCraft v1: bounded, lossless subset of RGB U8 Normal raster documents.
use super::{
    bundle::{add, unpack, unzip, zip, Files},
    *,
};
use serde_json::{json, Value as V};
use std::{collections::BTreeSet, io::Read};
const BAD: &str = "pcraft 字段无效或不支持（限 Normal/Multiply RGBA8 和 U8 蒙版）";
const META: &str = "此元数据无法无损转换为 pcraft";
const TILE: usize = 256;

fn doc() -> V {
    json!({"id":1,"name":"Untitled.pcraft","size":{"width":0,"height":0},"resolution_dpi":72.0,"mode":"Rgb","depth":"U8","icc_profile":null,"layers":[],"channels":[],"guides":{"horizontal":[],"vertical":[]},"ruler_origin":[0.0,0.0],"selection":null,"metadata":{"xmp":null,"exif":null,"text":[],"psd_resources":[],"psd_global_blocks":[]},"global_light":{"angle":120.0,"altitude":30.0},"paths":[],"work_path":null,"clipping_path":null,"quick_mask":null,"mask_overlay":{"color":{"mode":"Rgb","c":[1.0,0.0,0.0,0.0],"alpha":1.0},"opacity":0.5},"patterns":[],"color_table":null,"duotone":null,"layer_comps":[],"last_applied_comp":null,"last_document_state":null,"variables":{"defs":[],"data_sets":[],"active":null},"timeline":null,"measurement":{"scale":{"pixel_length":1.0,"logical_length":1.0,"units":"pixels"},"count_groups":[],"active_count_group":0,"ruler":null},"notes":[],"text_styles":{"character":[],"paragraph":[],"basic":{"id":0,"name":"Basic Paragraph","para_attrs":{},"char_attrs":{}},"psd_raw":null}})
}
fn layer() -> V {
    json!({"id":0,"name":"","visible":true,"locks":{"transparency":false,"pixels":false,"position":false,"artboard":false,"all":false},"blend":"Normal","opacity":1.0,"fill_opacity":1.0,"clipped":false,"mask":null,"vector_mask":null,"effects":{"enabled":true,"items":[],"psd_raw":null,"reference":null},"label":"None","content":{"kind":"raster","surface":{"format":{"mode":"Rgb","sample":"U8","alpha":true},"default":"00000000","tiles":[]}},"psd_blocks":[],"psd_id":null,"fill_cache":null,"link_group":null,"video":null})
}
fn integer(v: &V) -> Result<u32> {
    v.as_u64().and_then(|i| u32::try_from(i).ok()).ok_or(BAD)
}
fn chunk(out: &mut Vec<u8>, tag: &[u8; 4], bytes: &[u8]) {
    out.extend((bytes.len() as u32).to_be_bytes());
    let at = out.len();
    out.extend(tag);
    out.extend(bytes);
    out.extend(crc32fast::hash(&out[at..]).to_be_bytes())
}
fn png_meta(d: &V, files: &Files, used: &mut BTreeSet<String>) -> Result<Vec<u8>> {
    let mut meta = vec![];
    let m = &d["metadata"];
    for (v, icc) in [(&d["icc_profile"], true), (&m["exif"], false)] {
        if !v.is_null() {
            let hash = v.as_str().ok_or(META)?;
            let key = format!("blobs/{hash}.zst");
            let raw = unpack(files.get(&key).ok_or(META)?, hash, 2 << 20)?;
            used.insert(key);
            if icc {
                let mut x = b"ICC Profile\0\0".to_vec();
                flate2::read::ZlibEncoder::new(&raw[..], flate2::Compression::default())
                    .read_to_end(&mut x)
                    .map_err(|_| META)?;
                chunk(&mut meta, b"iCCP", &x)
            } else {
                chunk(&mut meta, b"eXIf", &raw)
            }
        }
    }
    let dpi = d["resolution_dpi"]
        .as_f64()
        .filter(|n| *n > 0.0 && *n <= 100000.0)
        .ok_or(META)?;
    let ppm = ((dpi / 0.0254).round() as u32).to_be_bytes();
    chunk(&mut meta, b"pHYs", &[&ppm[..], &ppm[..], &[1]].concat());
    if !m["xmp"].is_null() {
        let x = m["xmp"].as_str().ok_or(META)?;
        chunk(
            &mut meta,
            b"iTXt",
            &[&b"XML:com.adobe.xmp\0\0\0\0\0"[..], x.as_bytes()].concat(),
        )
    }
    for pair in m["text"].as_array().ok_or(META)? {
        if pair.as_array().ok_or(META)?.len() != 2 {
            return Err(META);
        }
        let k = pair[0].as_str().ok_or(META)?;
        let v = pair[1].as_str().ok_or(META)?;
        if !k.is_ascii()
            || !v.is_ascii()
            || k.contains('\0')
            || v.contains('\0')
            || !(1..=79).contains(&k.len())
        {
            return Err(META);
        }
        chunk(&mut meta, b"tEXt", format!("{k}\0{v}").as_bytes())
    }
    metadata(&meta, true)
}
fn project_meta(mut meta: &[u8], files: &mut Files) -> Result<V> {
    let mut d = doc();
    let mut seen = BTreeSet::new();
    while !meta.is_empty() {
        let n = u32::from_be_bytes(take(&mut meta, 4)?.try_into().unwrap());
        let tag = take(&mut meta, 4)?;
        let x = take(&mut meta, n as usize)?;
        take(&mut meta, 4)?;
        if tag != b"tEXt" && !seen.insert(tag) {
            return Err(META);
        }
        match tag {
            b"iCCP" => {
                let i = x.iter().position(|b| *b == 0).ok_or(META)?;
                if x.get(i + 1) != Some(&0) {
                    return Err(META);
                }
                let mut raw = Vec::new();
                flate2::read::ZlibDecoder::new(&x[i + 2..])
                    .take(2097153)
                    .read_to_end(&mut raw)
                    .map_err(|_| META)?;
                if raw.is_empty() || raw.len() > 2 << 20 {
                    return Err(META);
                }
                d["icc_profile"] = json!(add(files, "blobs", &raw))
            }
            b"eXIf" if n > 0 => d["metadata"]["exif"] = json!(add(files, "blobs", x)),
            b"pHYs" if n == 9 && x[8] == 1 && x[..4] == x[4..8] => {
                let dpi = u32::from_be_bytes(x[..4].try_into().unwrap()) as f64 * 0.0254;
                d["resolution_dpi"] = json!(if (dpi - dpi.round()).abs() < 0.0127 {
                    dpi.round()
                } else {
                    dpi
                })
            }
            b"tEXt" if x.is_ascii() => {
                let (k, v) = std::str::from_utf8(x)
                    .unwrap()
                    .split_once('\0')
                    .ok_or(META)?;
                d["metadata"]["text"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!([k, v]))
            }
            b"iTXt" => {
                d["metadata"]["xmp"] = json!(std::str::from_utf8(
                    x.strip_prefix(b"XML:com.adobe.xmp\0\0\0\0\0").ok_or(META)?
                )
                .map_err(|_| META)?)
            }
            _ => return Err(META),
        }
    }
    Ok(d)
}
impl Editor {
    pub(super) fn from_pc(data: &[u8]) -> Result<Self> {
        let mut files = unzip(data)?;
        let bytes = files.remove("manifest.json").ok_or(BAD)?;
        if bytes.len() > 2 << 20 {
            return Err(BAD);
        }
        let root: V = serde_json::from_slice(&bytes).map_err(|_| BAD)?;
        if root["format_version"] != 1 {
            return Err("不支持的 pcraft 版本");
        }
        if root.as_object().ok_or(BAD)?.len() != 5
            || !root["generator"].is_string()
            || root["thumbnail"] != "thumb.png"
            || root["composite"] != "composite/preview.png"
        {
            return Err(BAD);
        }
        for k in ["thumb.png", "composite/preview.png"] {
            metadata(&files.remove(k).ok_or(BAD)?, false)?;
        }
        let mut used = BTreeSet::new();
        let d = &root["document"];
        let w = integer(&d["size"]["width"])?;
        let h = integer(&d["size"]["height"])?;
        size(w, h)?;
        let mut expected = doc();
        expected["size"] = json!({"width":w,"height":h});
        if integer(&d["id"])? == 0 || !d["name"].is_string() {
            return Err(BAD);
        }
        for k in [
            "id",
            "name",
            "resolution_dpi",
            "icc_profile",
            "layers",
            "selection",
        ] {
            expected[k] = d[k].clone()
        }
        for k in ["xmp", "exif", "text"] {
            expected["metadata"][k] = d["metadata"][k].clone()
        }
        if expected != *d {
            return Err(BAD);
        }
        let meta = png_meta(d, &files, &mut used)?;
        let all = d["layers"].as_array().ok_or(BAD)?;
        if !(1..=4).contains(&all.len()) {
            return Err(BAD);
        }
        let mut layers = vec![];
        let mut ids = BTreeSet::new();
        for l in all {
            let mut e = layer();
            for k in ["id", "name", "visible", "opacity", "mask", "blend"] {
                e[k] = l[k].clone()
            }
            let tiles = &l["content"]["surface"]["tiles"];
            e["content"]["surface"]["tiles"] = tiles.clone();
            if e != *l {
                return Err(BAD);
            }
            let id = integer(&l["id"])?;
            if id == 0 || id > u32::MAX - 8 || !ids.insert(id) {
                return Err(BAD);
            }
            let name = l["name"]
                .as_str()
                .filter(|n| n.len() <= 512)
                .ok_or(BAD)?
                .to_owned();
            let visible = l["visible"].as_bool().ok_or(BAD)?;
            let opacity = l["opacity"]
                .as_f64()
                .filter(|x| (0.0..=1.0).contains(x))
                .ok_or(BAD)?;
            let blend = match l["blend"].as_str() {
                Some("Normal") => BlendMode::Normal,
                Some("Multiply") => BlendMode::Multiply,
                _ => return Err(BAD),
            };
            let mask = if !l["mask"].is_null() {
                let m = &l["mask"];
                let enabled = m["enabled"].as_bool().ok_or(BAD)?;
                let linked = m["linked"].as_bool().ok_or(BAD)?;
                if *m
                    != json!({"surface":m["surface"],"enabled":enabled,"linked":linked,"density":1.0,"feather":0.0})
                {
                    return Err("暂不支持动态羽化或密度蒙版");
                }
                Some(Mask {
                    enabled,
                    linked,
                    values: gray(&m["surface"], w, h, &files, &mut used)?,
                })
            } else {
                None
            };
            let pix = decode(tiles, 4, w, h, &files, &mut used)?;
            layers.push(Layer {
                mask,
                blend,
                id,
                name,
                visible,
                opacity,
                pixels: Arc::new(pix),
            })
        }
        let selection = if d["selection"].is_null() {
            None
        } else {
            Some(gray(&d["selection"], w, h, &files, &mut used)?)
        };
        if files.len() != used.len() {
            return Err("存在不支持的附加对象");
        }
        let mut ed = Self::new(
            w,
            h,
            meta,
            Scene {
                selection,
                active: layers.len() - 1,
                layers,
            },
            *ids.last().unwrap() + 1,
        );
        expected["layers"] = json!([]);
        ed.original_doc = Some(expected);
        Ok(ed)
    }
    pub(super) fn to_pc(&self, preview: &[u8]) -> Result<Vec<u8>> {
        if self.preview.is_some() {
            return Err("请先应用或取消预览");
        }
        let mut f = Files::new();
        let mut d = project_meta(&self.meta, &mut f)?;
        if let Some(old) = &self.original_doc {
            d = old.clone()
        }
        let (w, h) = (self.width as usize, self.height as usize);
        d["size"] = json!({"width":w,"height":h});
        let mut layers = vec![];
        for l in &self.scene.layers {
            let mut e = layer();
            e["id"] = json!(l.id);
            e["name"] = json!(l.name);
            e["visible"] = json!(l.visible);
            e["opacity"] = json!(l.opacity);
            e["content"]["surface"]["tiles"] = encode_tiles(&l.pixels, w, h, 4, &mut f);
            e["blend"] = json!(format!("{:?}", l.blend));
            if let Some(m) = &l.mask {
                e["mask"] = json!({"enabled":m.enabled,"linked":m.linked,"density":1.0,"feather":0.0,"surface":gray_value(encode_tiles(&m.values,w,h,1,&mut f))});
            }
            layers.push(e)
        }
        d["selection"] = self.scene.selection.as_ref().map_or(V::Null, |values| {
            gray_value(encode_tiles(values, w, h, 1, &mut f))
        });
        d["layers"] = json!(layers);
        let manifest = json!({"format_version":1,"generator":"Vel Raster","document":d,"thumbnail":"thumb.png","composite":"composite/preview.png"});
        f.insert(
            "manifest.json".into(),
            serde_json::to_vec(&manifest).map_err(|_| BAD)?,
        );
        for path in ["thumb.png", "composite/preview.png"] {
            f.insert(path.into(), preview.to_vec());
        }
        let bytes = zip(f)?;
        let _verified = Self::from_pc(&bytes)?;
        Ok(bytes)
    }
}

fn gray_value(tiles: V) -> V {
    json!({"format":{"mode":"Grayscale","sample":"U8","alpha":false},"default":"00","tiles":tiles})
}
fn gray(v: &V, w: u32, h: u32, files: &Files, used: &mut BTreeSet<String>) -> Result<Arc<Vec<u8>>> {
    let tiles = &v["tiles"];
    if *v != gray_value(tiles.clone()) {
        return Err("不支持的遮罩格式或默认值");
    };
    Ok(Arc::new(decode(tiles, 1, w, h, files, used)?))
}
fn decode(
    tiles: &V,
    channels: usize,
    w: u32,
    h: u32,
    files: &Files,
    used: &mut BTreeSet<String>,
) -> Result<Vec<u8>> {
    let tile_len = TILE * TILE * channels;
    let mut pix = vec![0; w as usize * h as usize * channels];
    let mut seen = BTreeSet::new();
    for t in tiles.as_array().ok_or(BAD)? {
        let x = integer(&t["tx"])? as usize * TILE;
        let y = integer(&t["ty"])? as usize * TILE;
        if t.as_object().ok_or(BAD)?.len() != 3
            || x >= w as usize
            || y >= h as usize
            || !seen.insert((x, y))
        {
            return Err(BAD);
        }
        let hash = t["hash"].as_str().ok_or(BAD)?;
        let key = format!("tiles/{hash}.zst");
        let tile = unpack(files.get(&key).ok_or(BAD)?, hash, tile_len)?;
        used.insert(key);
        if tile.len() != tile_len {
            return Err(BAD);
        }
        for (j, row) in tile.chunks_exact(TILE * channels).enumerate() {
            let n = if y + j < h as usize {
                (w as usize - x).min(TILE) * channels
            } else {
                0
            };
            if row[n..].iter().any(|b| *b != 0) {
                return Err("暂不支持画布外像素");
            }
            if n > 0 {
                let i = ((y + j) * w as usize + x) * channels;
                pix[i..i + n].copy_from_slice(&row[..n])
            }
        }
    }
    Ok(pix)
}
fn encode_tiles(pixels: &[u8], w: usize, h: usize, channels: usize, f: &mut Files) -> V {
    let mut tiles = vec![];
    for x in (0..w).step_by(TILE) {
        for y in (0..h).step_by(TILE) {
            let mut tile = vec![0; TILE * TILE * channels];
            let n = (w - x).min(TILE) * channels;
            for j in 0..(h - y).min(TILE) {
                let a = ((y + j) * w + x) * channels;
                let start = j * TILE * channels;
                tile[start..start + n].copy_from_slice(&pixels[a..a + n])
            }
            if tile.iter().any(|v| *v != 0) {
                tiles.push(json!({"tx":x/TILE,"ty":y/TILE,"hash":add(f,"tiles",&tile)}))
            }
        }
    }
    json!(tiles)
}
