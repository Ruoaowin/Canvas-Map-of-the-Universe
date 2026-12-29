// MIT. Copyright (c) 2026 ArtCraft Team and the PhotoCraft contributors
// Adapted from 3d66f4ef4448acd3ff969884df052d4b8cacf2f7; see NOTICE-S3.txt.
use super::{Editor as Session, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
type Run = fn(&mut Session, &Value) -> Result<Value>;
type Enabled = fn(&Session) -> std::result::Result<(), String>;

/// Metadata + implementation for one command.
pub struct CommandSpec {
    pub id: &'static str,
    pub label: &'static str,
    /// Menu placement, e.g. `["Layer", "New"]`. Empty = not in menus.
    pub menu: &'static [&'static str],
    /// Default shortcut in egui-style notation (`Cmd+Shift+N`), mapped per platform by the UI.
    pub shortcut: Option<&'static str>,
    /// Human/agent-readable parameter description (JSON-ish).
    pub params: &'static str,
    pub enabled: Enabled,
    pub run: Run,
    /// Record in the session journal (false for queries).
    pub journal: bool,
}

/// One command table: a module's or a table fragment's specs, under the name that identifies it
/// when two installs are compared and in the order test's messages.
pub type Table = (&'static str, fn() -> Vec<CommandSpec>);
/// One `command.list` / `engine.commands` row for `c`, given why it can't run now (`None` = it can).
/// `disabledReason` is that message; `needsDocument` is true when the reason is that no document is
/// open (#3664), so an agent can tell "open or create a document first" from a precondition that a
/// document alone won't meet (a selection, an empty clipboard).
pub fn list_entry(s: &Session, c: &CommandSpec, reason: Option<String>) -> Value {
    let needs_document = s.scene.layers.is_empty()
        && reason.as_deref().is_some_and(|r| {
            ["no document", "no active document", "no open document"]
                .iter()
                .any(|p| r.starts_with(p))
        });
    let mut entry = json!({
        "id": c.id, "label": c.label, "menu": c.menu, "shortcut": c.shortcut, "params": c.params,
        "enabled": reason.is_none(), "disabledReason": reason, "needsDocument": needs_document,
    });
    if let (Some(k), Some(o)) = (search_keywords(c.id), entry.as_object_mut()) {
        o.insert("keywords".into(), json!(k));
    }
    entry
}

/// Other names a command is looked for by, beyond its id and label: the Photoshop tools and
/// options it stands for (#5060). `select.rect` is also the Elliptical and Single Row/Column
/// Marquee, which an agent searches for as "ellipse" or "marquee". The RAW Develop filter and
/// RAW Defaults keep Photoshop's "Camera Raw" name as a search alias only: the menus and windows
/// say "RAW Develop" (#12403).
pub(crate) const SEARCH_KEYWORDS: &[(&str, &str)] = &[
    ("select.rect", "Rectangular Marquee, Elliptical Marquee (\"ellipse\":true), ellipse, oval, circle, Single Row/Column Marquee (\"line\")"),
    ("image.imageRotation.180", "Rotate Canvas, Image Rotation"),
    ("image.imageRotation.90cw", "Rotate Canvas, Image Rotation"),
    ("image.imageRotation.90ccw", "Rotate Canvas, Image Rotation"),
    ("edit.transform.rotate180", "Layer Rotation"),
    ("edit.transform.rotate90Cw", "Layer Rotation"),
    ("edit.transform.rotate90Ccw", "Layer Rotation"),
    ("image.rotation.arbitrary", "Rotate Canvas, Image Rotation"),
    ("filter.cameraRaw", "Camera Raw Filter"),
    ("edit.preferences.rawDefaults", "Camera Raw Defaults"),
];

/// [`SEARCH_KEYWORDS`] of command `id`, if it has any.
pub fn search_keywords(id: &str) -> Option<&'static str> {
    SEARCH_KEYWORDS
        .iter()
        .find(|(k, _)| *k == id)
        .map(|(_, words)| *words)
}

/// Does a [`list_entry`] row match a command-list filter (`commands --filter`, `engine.commands`,
/// MCP `command_list`)? Its id, label or keywords contain `needle`, ignoring case.
pub fn list_entry_matches(entry: &Value, needle: &str) -> bool {
    let needle = needle.to_lowercase();
    ["id", "label", "keywords"].iter().any(|k| {
        entry
            .get(*k)
            .and_then(Value::as_str)
            .is_some_and(|v| v.to_lowercase().contains(&needle))
    })
}
struct Registry {
    specs: Vec<CommandSpec>,
    by_id: HashMap<&'static str, usize>,
}

impl Registry {
    fn new(specs: Vec<CommandSpec>) -> Self {
        let mut by_id = HashMap::with_capacity(specs.len());
        for (index, spec) in specs.iter().enumerate() {
            // Preserve the linear lookup's first-match behavior if an id is duplicated.
            by_id.entry(spec.id).or_insert(index);
        }
        Self { specs, by_id }
    }

    fn get(&self, id: &str) -> Option<&CommandSpec> {
        self.by_id.get(id).and_then(|&index| self.specs.get(index))
    }
}

/// Every command of `tables`, in registry order: by `order` where it lists them, else in table order.
fn build(tables: &[Table], order: Option<&str>) -> Vec<CommandSpec> {
    let specs = tables.iter().flat_map(|(_, specs)| specs());
    let mut specs: Vec<CommandSpec> = specs.collect();
    if let Some(order) = order {
        let rank: HashMap<&str, usize> = order.lines().enumerate().map(|(i, id)| (id, i)).collect();
        specs.sort_by_key(|c| rank.get(c.id).copied().unwrap_or(usize::MAX));
    }
    specs
}
pub const TOOLS: &[(&str, &str, Option<&str>)] = &[
    ("tools.select.move", "Move Tool", Some("V")),
    ("tools.select.artboard", "Artboard Tool", Some("V")),
    (
        "tools.select.rectMarquee",
        "Rectangular Marquee Tool",
        Some("M"),
    ),
    (
        "tools.select.ellipseMarquee",
        "Elliptical Marquee Tool",
        Some("M"),
    ),
    (
        "tools.select.singleRowMarquee",
        "Single Row Marquee Tool",
        None,
    ),
    (
        "tools.select.singleColumnMarquee",
        "Single Column Marquee Tool",
        None,
    ),
    (
        "tools.select.selectionBrush",
        "Selection Brush Tool",
        Some("L"),
    ),
    ("tools.select.lasso", "Lasso Tool", Some("L")),
    (
        "tools.select.polygonLasso",
        "Polygonal Lasso Tool",
        Some("L"),
    ),
    (
        "tools.select.magneticLasso",
        "Magnetic Lasso Tool",
        Some("L"),
    ),
    ("tools.select.magicWand", "Magic Wand Tool", Some("W")),
    ("tools.select.crop", "Crop Tool", Some("C")),
    (
        "tools.select.perspectiveCrop",
        "Perspective Crop Tool",
        Some("C"),
    ),
    ("tools.select.eyedropper", "Eyedropper Tool", Some("I")),
    ("tools.select.colorSampler", "Color Sampler Tool", Some("I")),
    ("tools.select.ruler", "Ruler Tool", Some("I")),
    ("tools.select.note", "Note Tool", Some("I")),
    ("tools.select.count", "Count Tool", Some("I")),
    ("tools.select.brush", "Brush Tool", Some("B")),
    ("tools.select.pencil", "Pencil Tool", Some("B")),
    (
        "tools.select.colorReplacement",
        "Color Replacement Tool",
        Some("B"),
    ),
    ("tools.select.mixerBrush", "Mixer Brush Tool", Some("B")),
    ("tools.select.eraser", "Eraser Tool", Some("E")),
    (
        "tools.select.backgroundEraser",
        "Background Eraser Tool",
        Some("E"),
    ),
    ("tools.select.magicEraser", "Magic Eraser Tool", Some("E")),
    ("tools.select.gradient", "Gradient Tool", Some("G")),
    ("tools.select.paintBucket", "Paint Bucket Tool", Some("G")),
    ("tools.select.type", "Horizontal Type Tool", Some("T")),
    ("tools.select.verticalType", "Vertical Type Tool", Some("T")),
    (
        "tools.select.horizontalTypeMask",
        "Horizontal Type Mask Tool",
        Some("T"),
    ),
    (
        "tools.select.verticalTypeMask",
        "Vertical Type Mask Tool",
        Some("T"),
    ),
    ("tools.select.hand", "Hand Tool", Some("H")),
    ("tools.select.rotateView", "Rotate View Tool", Some("R")),
    ("tools.select.zoom", "Zoom Tool", Some("Z")),
    (
        "tools.select.spotHealing",
        "Spot Healing Brush Tool",
        Some("J"),
    ),
    ("tools.select.remove", "Remove Tool", Some("J")),
    ("tools.select.healing", "Healing Brush Tool", Some("J")),
    ("tools.select.patch", "Patch Tool", Some("J")),
    (
        "tools.select.contentAwareMove",
        "Content-Aware Move Tool",
        Some("J"),
    ),
    ("tools.select.redEye", "Red Eye Tool", Some("J")),
    ("tools.select.cloneStamp", "Clone Stamp Tool", Some("S")),
    ("tools.select.patternStamp", "Pattern Stamp Tool", Some("S")),
    ("tools.select.historyBrush", "History Brush Tool", Some("Y")),
    (
        "tools.select.artHistoryBrush",
        "Art History Brush Tool",
        Some("Y"),
    ),
    ("tools.select.blur", "Blur Tool", None),
    ("tools.select.sharpen", "Sharpen Tool", None),
    ("tools.select.smudge", "Smudge Tool", None),
    (
        "tools.select.adjustmentBrush",
        "Adjustment Brush Tool",
        None,
    ),
    ("tools.select.dodge", "Dodge Tool", Some("O")),
    ("tools.select.burn", "Burn Tool", Some("O")),
    ("tools.select.sponge", "Sponge Tool", Some("O")),
    (
        "tools.select.quickSelection",
        "Quick Selection Tool",
        Some("W"),
    ),
    (
        "tools.select.objectSelection",
        "Object Selection Tool",
        Some("W"),
    ),
    ("tools.select.pen", "Pen Tool", Some("P")),
    ("tools.select.freeformPen", "Freeform Pen Tool", Some("P")),
    ("tools.select.curvaturePen", "Curvature Pen Tool", Some("P")),
    ("tools.select.addAnchorPoint", "Add Anchor Point Tool", None),
    (
        "tools.select.deleteAnchorPoint",
        "Delete Anchor Point Tool",
        None,
    ),
    ("tools.select.convertPoint", "Convert Point Tool", None),
    (
        "tools.select.pathSelection",
        "Path Selection Tool",
        Some("A"),
    ),
    (
        "tools.select.directSelection",
        "Direct Selection Tool",
        Some("A"),
    ),
    ("tools.select.rectangle", "Rectangle Tool", Some("U")),
    ("tools.select.ellipseShape", "Ellipse Tool", Some("U")),
    ("tools.select.triangle", "Triangle Tool", Some("U")),
    ("tools.select.polygon", "Polygon Tool", Some("U")),
    ("tools.select.star", "Star Tool", Some("U")),
    ("tools.select.line", "Line Tool", Some("U")),
    ("tools.select.customShape", "Custom Shape Tool", Some("U")),
    ("tools.select.slice", "Slice Tool", Some("C")),
    ("tools.select.sliceSelect", "Slice Select Tool", Some("C")),
    ("tools.select.frame", "Frame Tool", Some("K")),
];

/// The default key of tool shortcut `id`, if it's a tool.
pub fn tool_default(id: &str) -> Option<Option<&'static str>> {
    TOOLS.iter().find(|t| t.0 == id).map(|t| t.2)
}

include!("adapter.rs");
