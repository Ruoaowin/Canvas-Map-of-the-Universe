// Local adapters for the reviewed subset. No implicit route to a shell, file, or network command.
use super::{Arc, BlendMode, Mask};
use std::sync::LazyLock;
const BAD: &str = "E_PARAMS: 参数无效或不支持";
fn allow(s: &Session, id: &str) -> std::result::Result<(), String> {
    let scene = &s.scene;
    let l = &scene.layers[scene.active];
    let why = match id {
        _ if s.preview.is_some() && id != "command.list" => "请先应用或取消预览",
        "edit.undo" | "history.undo" if s.undo.is_empty() => "无可撤销操作",
        "edit.redo" | "history.redo" if s.redo.is_empty() => "无可重做操作",
        "layer.duplicate" if scene.layers.len() >= 4 || scene.selection.is_some() => {
            "最多四层，请先取消选区"
        }
        "layer.arrange.sendBackward" if scene.active == 0 => "已在底层",
        "layer.arrange.bringForward" if scene.active + 1 == scene.layers.len() => "已在顶层",
        "edit.fill" | "layer.layerMask.enabled" if l.mask.is_none() => "需要栅格蒙版",
        "layer.layerMask.revealSelection" if l.mask.is_some() || scene.selection.is_none() => {
            "需要选区且图层还没有蒙版"
        }
        "select.inverse" | "select.deselect" if scene.selection.is_none() => "需要选区",
        "image.adjustments.invert" if !l.visible || scene.selection.is_some() => {
            "请显示当前层并取消选区"
        }
        "vel.pencil" if !l.visible || scene.selection.is_some() => "仅支持无选区的可见像素层",
        "vel.fillPixels" if !l.visible => "请先显示当前层",
        _ => return Ok(()),
    };
    Err(why.into())
}
fn keys(p: &Value, ks: &[&str]) -> Result<()> {
    if p.as_object()
        .ok_or(BAD)?
        .keys()
        .any(|k| !ks.contains(&k.as_str()))
    {
        return Err(BAD);
    }
    Ok(())
}
fn num(v: &Value) -> Result<usize> {
    v.as_u64()
        .filter(|n| *n <= 16384)
        .map(|n| n as usize)
        .ok_or(BAD)
}
fn coords(p: &Value, s: &Session) -> Result<(usize, usize)> {
    let x = num(&p["x"])?;
    let y = num(&p["y"])?;
    if x >= s.width as usize || y >= s.height as usize {
        return Err(BAD);
    }
    Ok((x, y))
}
fn paint_color(v: &Value) -> Result<[u8; 4]> {
    let mut rgba = [255, 60, 40, 255];
    if !v.is_null() {
        let rgb = v.as_array().filter(|a| a.len() == 3).ok_or(BAD)?;
        for (dst, n) in rgba.iter_mut().zip(rgb) {
            *dst = n.as_u64().and_then(|v| u8::try_from(v).ok()).ok_or(BAD)?;
        }
    }
    Ok(rgba)
}
fn route(s: &mut Session, id: &'static str, p: &Value) -> Result<Value> {
    let mut next = s.scene.clone();
    let i = next.active;
    let layer = &mut next.layers[i];
    let w = s.width as usize;
    let h = s.height as usize;
    match id {
        "command.list" => {
            keys(p, &["filter"])?;
            let filter = p
                .get("filter")
                .map(|x| x.as_str().ok_or(BAD))
                .transpose()?
                .unwrap_or("");
            return Ok(json!(list(s)
                .into_iter()
                .filter(|r| list_entry_matches(r, filter))
                .collect::<Vec<_>>()));
        }
        "document.pixel" => {
            keys(p, &["x", "y"])?;
            let (x, y) = coords(p, s)?;
            return Ok(json!(Session::sample_at(&s.scene,y*w+x).map(f64::from)));
        }
        "tools.select.rectMarquee" | "tools.select.pencil" => {
            keys(p, &[])?;
            s.tool = id;
            return Ok(json!({"tool":id,"shortcut":tool_default(id)}));
        }
        "layer.select" => {
            keys(p, &["layer"])?;
            s.scene.active = s
                .scene
                .layers
                .iter()
                .position(|a| p["layer"] == a.id)
                .ok_or(BAD)?;
            return Ok(json!({"active":s.scene.active}));
        }
        "image.adjustments.invert"
        | "edit.undo"
        | "edit.redo"
        | "history.undo"
        | "history.redo"
        | "layer.duplicate" => {
            keys(p, &[])?;
            s.command(match id {
                "edit.undo" | "history.undo" => 6,
                "edit.redo" | "history.redo" => 7,
                "layer.duplicate" => 8,
                _ => 11,
            })?;
            return Ok(json!({"revision":s.rev}));
        }
        "layer.arrange.sendBackward" | "layer.arrange.bringForward" => {
            keys(p, &[])?;
            next.active = if id.ends_with("sendBackward") {
                i - 1
            } else {
                i + 1
            };
            next.layers.swap(i, next.active)
        }
        "layer.setProps" => {
            keys(p, &["opacity", "visible", "blend"])?;
            if p.as_object().unwrap().is_empty() {
                return Err(BAD);
            }
            if let Some(v) = p.get("opacity") {
                layer.opacity = v.as_f64().filter(|n| (0.0..=1.0).contains(n)).ok_or(BAD)?
            }
            if let Some(v) = p.get("visible") {
                layer.visible = v.as_bool().ok_or(BAD)?
            }
            if let Some(v) = p.get("blend") {
                layer.blend = match v.as_str() {
                    Some("Multiply") => BlendMode::Multiply,
                    Some("Normal") => BlendMode::Normal,
                    _ => return Err(BAD),
                }
            }
        }
        "layer.layerMask.enabled" => {
            keys(p, &["enabled"])?;
            let m = layer.mask.as_mut().ok_or(BAD)?;
            m.enabled = p
                .get("enabled")
                .map(|x| x.as_bool().ok_or(BAD))
                .transpose()?
                .unwrap_or(!m.enabled)
        }
        "edit.fill" => {
            keys(p, &["contents", "target"])?;
            if p["target"] != "mask" {
                return Err(BAD);
            }
            let value = match p["contents"].as_str() {
                Some("black") => 0,
                Some("white") => 255,
                Some("gray") => 128,
                _ => return Err(BAD),
            };
            let m = Arc::make_mut(&mut layer.mask.as_mut().ok_or(BAD)?.values);
            for (j, v) in m.iter_mut().enumerate() {
                let k = next.selection.as_ref().map_or(255, |x| x[j] as u32);
                *v = ((value * k + *v as u32 * (255 - k) + 127) / 255) as u8
            }
        }
        "select.rect" | "select.all" => {
            let (x, y, d, e) = if id == "select.all" {
                keys(p, &[])?;
                (0, 0, w, h)
            } else {
                keys(p, &["x", "y", "width", "height"])?;
                let (x, y) = coords(p, s)?;
                (x, y, num(&p["width"])?, num(&p["height"])?)
            };
            if d == 0 || e == 0 || x + d > w || y + e > h {
                return Err(BAD);
            }
            let mut v = vec![0; w * h];
            for row in y..y + e {
                v[row * w + x..row * w + x + d].fill(255)
            }
            next.selection = Some(Arc::new(v))
        }
        "select.deselect" => {
            keys(p, &[])?;
            next.selection = None
        }
        "select.inverse" => {
            keys(p, &[])?;
            let m = Arc::make_mut(next.selection.as_mut().ok_or(BAD)?);
            for v in &mut *m {
                *v = 255 - *v
            }
            if m.iter().all(|v| *v == 0) {
                next.selection = None
            }
        }
        "layer.layerMask.revealSelection" => {
            keys(p, &[])?;
            layer.mask = Some(Mask {
                enabled: true,
                linked: true,
                values: next.selection.take().ok_or(BAD)?,
            })
        }
        "vel.fillPixels" => {
            keys(p, &["color"])?;
            let color = paint_color(&p["color"])?;
            for (index, pixel) in Arc::make_mut(&mut layer.pixels).chunks_exact_mut(4).enumerate() {
                let a = next.selection.as_ref().map_or(255, |mask| mask[index] as u32);
                if a == 0 { continue; }
                let retained = pixel[3] as u32 * (255 - a);
                let total = 255 * a + retained;
                for c in 0..3 {
                    pixel[c] = ((color[c] as u32 * 255 * a + pixel[c] as u32 * retained + total/2)/total) as u8;
                }
                pixel[3] = ((total + 127)/255) as u8;
            }
        }
        "vel.pencil" => {
            keys(p, &["points", "color"])?;
            let color = paint_color(&p["color"])?;
            if s.tool != "tools.select.pencil" {
                return Err(BAD);
            }
            let points = p["points"]
                .as_array()
                .filter(|v| !v.is_empty() && v.len() <= 512)
                .ok_or(BAD)?;
            let mut last = None;
            let pix = Arc::make_mut(&mut layer.pixels);
            for point in points {
                keys(point, &["x", "y"])?;
                let (x, y) = coords(point, s)?;
                let (a, b) = last.unwrap_or((x, y));
                let steps = x.abs_diff(a).max(y.abs_diff(b)).max(1);
                for k in 0..=steps {
                    let col = (a * (steps - k) + x * k + steps / 2) / steps;
                    let row = (b * (steps - k) + y * k + steps / 2) / steps;
                    let off = (row * w + col) * 4;
                    pix[off..off + 4].copy_from_slice(&color)
                }
                last = Some((x, y))
            }
        }
        _ => return Err("E_UNSUPPORTED"),
    }
    s.push(next);
    Ok(json!({"revision":s.rev}))
}
macro_rules! spec {
    ($id:literal,$label:expr,$menu:expr,$sc:expr,$params:expr) => {
        CommandSpec {
            id: $id,
            label: $label,
            menu: $menu,
            shortcut: $sc,
            params: $params,
            journal: !matches!($id, "command.list" | "document.pixel"),
            enabled: |s| allow(s, $id),
            run: |s, p| route(s, $id, p),
        }
    };
}
fn entries() -> Vec<CommandSpec> {
    vec![
        spec!("edit.undo", "Undo", &["Edit"], Some("Cmd+Z"), "{}"),
        spec!("edit.redo", "Redo", &["Edit"], Some("Cmd+Shift+Z"), "{}"),
        spec!("history.undo", "Undo", &[], None, "{}"),
        spec!("history.redo", "Redo", &[], None, "{}"),
        spec!(
            "layer.duplicate",
            "Duplicate Layer…",
            &["Layer"],
            None,
            "{}"
        ),
        spec!("layer.select", "Select Layer", &[], None, "{layer:id}"),
        spec!(
            "layer.setProps",
            "Layer Properties",
            &[],
            None,
            "{blend:Normal|Multiply?,visible:bool?,opacity:0..1?}"
        ),
        spec!(
            "image.adjustments.invert",
            "Invert",
            &["Image", "Adjustments"],
            Some("Cmd+I"),
            "{}"
        ),
        spec!(
            "layer.arrange.sendBackward",
            "Send Backward",
            &["Layer", "Arrange"],
            Some("Cmd+["),
            "{}"
        ),
        spec!(
            "layer.arrange.bringForward",
            "Bring Forward",
            &["Layer", "Arrange"],
            Some("Cmd+]"),
            "{}"
        ),
        spec!(
            "layer.layerMask.enabled",
            "Disable Layer Mask",
            &["Layer", "Layer Mask"],
            None,
            "{enabled:bool?}"
        ),
        spec!(
            "layer.layerMask.revealSelection",
            "Reveal Selection",
            &["Layer", "Layer Mask"],
            None,
            "{}"
        ),
        spec!(
            "edit.fill",
            "Fill…",
            &["Edit"],
            Some("Shift+F5"),
            "{contents:black|gray|white,target:mask}"
        ),
        spec!(
            "select.rect",
            "Rectangular Selection",
            &[],
            None,
            "{x:uint,y:uint,width:uint,height:uint}"
        ),
        spec!("select.all", "All", &["Select"], Some("Cmd+A"), "{}"),
        spec!(
            "select.inverse",
            "Inverse",
            &["Select"],
            Some("Cmd+Shift+I"),
            "{}"
        ),
        spec!(
            "select.deselect",
            "Deselect",
            &["Select"],
            Some("Cmd+D"),
            "{}"
        ),
        spec!("command.list", "List Commands", &[], None, "{filter:str?}"),
        spec!(
            "document.pixel",
            "Read Composite Pixel",
            &[],
            None,
            "{x:uint,y:uint} -> rgba f32"
        ),
        spec!(
            "tools.select.rectMarquee",
            "Rectangular Marquee Tool",
            &[],
            Some("M"),
            "{}"
        ),
        spec!("tools.select.pencil", "Pencil Tool", &[], Some("B"), "{}"),
        spec!("vel.pencil", "1 px", &[], None, "{points:[{x,y}],color:[r,g,b]}"),
        spec!("vel.fillPixels", "填充颜色", &[], None, "{color:[r,g,b]}"),
    ]
}
static REG: LazyLock<Registry> = LazyLock::new(|| {
    Registry::new(build(
        &[("local", entries)],
        Some(include_str!("order.txt")),
    ))
});
pub(super) fn list(s: &Session) -> Vec<Value> {
    REG.specs
        .iter()
        .map(|c| {
            let mut v = list_entry(s, c, (c.enabled)(s).err());
            v["checked"] = match c.id {
                "layer.layerMask.enabled" => json!(s.scene.layers[s.scene.active]
                    .mask
                    .as_ref()
                    .map(|m| m.enabled)),
                k if k.starts_with("tools.select.") => json!(s.tool == k),
                _ => Value::Null,
            };
            v["journal"] = json!(c.journal);
            v
        })
        .collect()
}
pub(super) fn execute(s: &mut Session, b: &[u8]) -> Result<Value> {
    if b.len() > 65536 {
        return Err(BAD);
    }
    let v: Value = serde_json::from_slice(b).map_err(|_| BAD)?;
    keys(&v, &["id", "params"])?;
    let c = REG
        .get(v["id"].as_str().ok_or(BAD)?)
        .ok_or("E_UNSUPPORTED: 未装载此引擎能力")?;
    (c.enabled)(s).map_err(|_| "E_DISABLED: 当前上下文不可用")?;
    (c.run)(s, &v["params"])
}
