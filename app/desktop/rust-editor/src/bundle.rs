//! Stored ZIP only. Never resolve archive paths on disk. Validate both directories.
use super::*;
use std::{collections::BTreeMap, io::Read};
pub type Files = BTreeMap<String, Vec<u8>>;
const BAD: &str = "pcraft ZIP 结构、条目或 CRC 无效";
fn word(data: &mut &[u8]) -> Result<usize> {
    Ok(u16::from_le_bytes(take(data, 2)?.try_into().unwrap()) as usize)
}
fn short(out: &mut Vec<u8>, n: usize) {
    out.extend((n as u16).to_le_bytes())
}
pub fn unzip(data: &[u8]) -> Result<Files> {
    if data.starts_with(MAGIC) {
        return Err("VELR 不是 pcraft，不能通过改名导入");
    }
    if data.len() < 22 || data.len() > MAX_DOC || !data.starts_with(b"PK\x03\x04") {
        return Err(BAD);
    }
    let (body, mut end) = data.split_at(data.len() - 22);
    if take(&mut end, 8)? != b"PK\x05\x06\0\0\0\0" {
        return Err("pcraft 截断或不支持的 ZIP");
    }
    let count = word(&mut end)?;
    if count == 0 || count > 300 || word(&mut end)? != count {
        return Err(BAD);
    }
    let n = num(&mut end)? as usize;
    let at = num(&mut end)? as usize;
    if at + n != body.len() || word(&mut end)? != 0 {
        return Err(BAD);
    }
    let (mut local, mut central) = body.split_at(at);
    let mut files = Files::new();
    for _ in 0..count {
        let off = at - local.len();
        if num(&mut central)? != 0x02014b50 || num(&mut local)? != 0x04034b50 {
            return Err(BAD);
        }
        word(&mut central)?;
        let mut head = take(&mut central, 26)?;
        if take(&mut local, 26)? != head {
            return Err(BAD);
        }
        word(&mut head)?;
        if num(&mut head)? != 0 {
            return Err("仅支持未加密的 stored ZIP");
        }
        num(&mut head)?;
        let crc = num(&mut head)?;
        let size = num(&mut head)?;
        if size != num(&mut head)? {
            return Err(BAD);
        }
        let len = word(&mut head)?;
        if len > 96 || word(&mut head)? != 0 || num(&mut central)? != 0 {
            return Err(BAD);
        }
        take(&mut central, 6)?;
        if num(&mut central)? as usize != off {
            return Err(BAD);
        }
        let name = take(&mut central, len)?;
        if take(&mut local, len)? != name {
            return Err(BAD);
        }
        let key = std::str::from_utf8(name).map_err(|_| BAD)?;
        let bytes = take(&mut local, size as usize)?;
        if crc32fast::hash(bytes) != crc || files.insert(key.to_owned(), bytes.to_vec()).is_some() {
            return Err(BAD);
        }
    }
    if !local.is_empty() || !central.is_empty() {
        return Err(BAD);
    }
    Ok(files)
}
pub fn zip(files: Files) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    let count = files.len();
    for (name, bytes) in files {
        let offset = out.len();
        put(&mut out, 0x04034b50);
        short(&mut out, 10);
        put(&mut out, 0);
        put(&mut out, 0x00210000);
        put(&mut out, crc32fast::hash(&bytes));
        for _ in 0..2 {
            put(&mut out, bytes.len() as u32)
        }
        short(&mut out, name.len());
        short(&mut out, 0);
        put(&mut central, 0x02014b50);
        short(&mut central, 20);
        central.extend(&out[offset + 4..]);
        central.extend([0; 10]);
        put(&mut central, offset as u32);
        central.extend(name.as_bytes());
        out.extend(name.as_bytes());
        out.extend(bytes);
    }
    let at = out.len();
    out.extend(&central);
    put(&mut out, 0x06054b50);
    put(&mut out, 0);
    short(&mut out, count);
    short(&mut out, count);
    put(&mut out, central.len() as u32);
    put(&mut out, at as u32);
    short(&mut out, 0);
    if out.len() > MAX_DOC {
        return Err("pcraft 超过 72 MiB");
    }
    Ok(out)
}
pub fn add(files: &mut Files, dir: &str, data: &[u8]) -> String {
    let hash = blake3::hash(data).to_hex().to_string();
    // Standard zstd single-segment frame, 32-bit content size, raw blocks.
    files.entry(format!("{dir}/{hash}.zst")).or_insert_with(|| {
        let mut out = vec![40, 181, 47, 253, 160];
        put(&mut out, data.len() as u32);
        let mut remaining = data.len();
        for block in data.chunks(131072) {
            remaining -= block.len();
            out.extend(
                &(((block.len() as u32) << 3) | u32::from(remaining == 0)).to_le_bytes()[..3],
            );
            out.extend(block)
        }
        out
    });
    hash
}
pub fn unpack(data: &[u8], hash: &str, max: usize) -> Result<Vec<u8>> {
    let bad = "pcraft 对象损坏或超出限制";
    let mut raw = vec![];
    if data.len() < 6 || !data.starts_with(&[40, 181, 47, 253]) || data[4] & 3 != 0 {
        return Err(bad);
    }
    if data[4] & 32 == 0 {
        if data[5] > 96 {
            return Err(bad);
        }
    } else {
        let n = [1, 2, 4, 8][(data[4] >> 6) as usize];
        let mut b = [0; 8];
        b[..n].copy_from_slice(data.get(5..5 + n).ok_or(bad)?);
        if u64::from_le_bytes(b) > max as u64 {
            return Err(bad);
        }
    }
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(data).map_err(|_| bad)?;
    (&mut decoder)
        .take(max as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| bad)?;
    if !decoder.into_inner().is_empty()
        || raw.is_empty()
        || raw.len() > max
        || blake3::hash(&raw).to_hex().as_str() != hash
    {
        return Err(bad);
    }
    Ok(raw)
}
