//! Run after next build. Keep both representations outside the public static tree.
use brotli::{enc::BrotliEncoderParams, BrotliCompress};
use flate2::{write::GzEncoder, Compression};
use serde_json::json;
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

fn hashed_asset(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    // Webpack emits chunk-<hash>.js, chunk.<hash>.js and <hash>.css.
    let hash = match name.rsplit_once('.') {
        Some((stem, "js")) => stem.rsplit_once(['-', '.']).map(|(_, hash)| hash),
        Some((stem, "css")) => Some(stem),
        _ => None,
    };
    hash.is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn collect(dir: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            collect(&entry.path(), files)?;
        } else if kind.is_file() && hashed_asset(&entry.path()) {
            files.push(entry.path());
        }
    }
    Ok(())
}

fn compress(data: &[u8]) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut gzip = GzEncoder::new(Vec::new(), Compression::best());
    gzip.write_all(data)?;
    let mut br = Vec::new();
    let params = BrotliEncoderParams {
        quality: 10,
        ..Default::default()
    };
    BrotliCompress(&mut &data[..], &mut br, &params)?;
    Ok((br, gzip.finish()?))
}

fn build(dist: &Path) -> io::Result<()> {
    let build_id = fs::read_to_string(dist.join("BUILD_ID"))?;
    let root = dist.join("static");
    let mut files = Vec::new();
    collect(&root, &mut files)?;
    files.sort();

    let output = dist.join("alga-static");
    fs::create_dir_all(&output)?;
    let manifest = output.join("index.json");
    if manifest.exists() {
        fs::remove_file(&manifest)?;
    }
    let mut assets = Vec::new();
    let mut total = 0;
    for file in files {
        let data = fs::read(&file)?;
        let (br, gzip) = compress(&data)?;
        if br.len() >= data.len() || gzip.len() >= data.len() {
            continue;
        }
        let name = file
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let id = assets.len();
        fs::write(output.join(format!("{id}.br")), &br)?;
        fs::write(output.join(format!("{id}.gzip")), &gzip)?;
        total += br.len() + gzip.len();
        assets.push(json!({"name": name, "br": br.len(), "gzip": gzip.len()}));
    }
    if assets.is_empty() {
        return Err(io::Error::other("no compressible hashed Next assets found"));
    }
    let index = json!({"buildId": build_id.trim(), "assets": assets});
    let temp = output.join("index.tmp");
    fs::write(&temp, index.to_string())?;
    fs::rename(temp, manifest)?;
    println!(
        "Precompressed {} assets ({total} additional bytes)",
        assets.len()
    );
    Ok(())
}

fn main() -> io::Result<()> {
    let dir = env::args_os()
        .nth(1)
        .expect("usage: alga-next-assets <.next directory>");
    build(Path::new(&dir))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn only_webpack_content_hashes() {
        for name in [
            "page-aaf1234567890123.js",
            "14.0123456789abcdef.js",
            "0123456789abcdef.css",
        ] {
            assert!(hashed_asset(Path::new(name)));
        }
        for name in [
            "x-0123456789abcdef.js.map",
            "_buildManifest.js",
            "styles.css",
            "x-0123456789abcdef.txt",
            "page-zzzzzzzzzzzzzzzz.js",
        ] {
            assert!(!hashed_asset(Path::new(name)));
        }
    }

    #[test]
    fn both_encodings_round_trip() -> io::Result<()> {
        let data = "const a = '🍎';\n".repeat(10000);
        let (br, gzip) = compress(data.as_bytes())?;
        let mut decoded = String::new();
        brotli::Decompressor::new(&br[..], 4096).read_to_string(&mut decoded)?;
        assert_eq!(decoded, data);
        decoded.clear();
        flate2::read::GzDecoder::new(&gzip[..]).read_to_string(&mut decoded)?;
        assert_eq!(decoded, data);
        Ok(())
    }
}
