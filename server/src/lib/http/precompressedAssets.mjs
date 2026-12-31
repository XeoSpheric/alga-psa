import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Negotiator from 'negotiator';

const encodings = ['br', 'gzip', 'identity'];
const prefix = '/_next/static/';
const cacheLimit = 4 * 1024 * 1024;

// Bound retained compressed bytes across both encodings. Share a read between
// simultaneous page loads and let the OS cache larger, infrequent chunks.
function assetReader(dir) {
  const cache = new Map();
  let bytes = 0;
  return (key, size) => {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.data;
    }
    const data = readFile(join(dir, key)).then((buffer) => {
      if (buffer.length !== size) throw Error('truncated asset');
      return buffer;
    });
    if (size <= cacheLimit) {
      while (bytes + size > cacheLimit) {
        const oldest = cache.keys().next().value;
        bytes -= cache.get(oldest).size;
        cache.delete(oldest);
      }
      cache.set(key, { data, size });
      bytes += size;
      data.catch(() => {
        if (cache.get(key)?.data === data) {
          cache.delete(key);
          bytes -= size;
        }
      });
    }
    return data;
  };
}

// Only manifest entries can be served. Filesystem paths use numeric build-time
// IDs, never any part of the request URL. Leave special requests to Next.
export async function loadPrecompressedAssets(dist) {
  const dir = join(dist, 'alga-static');
  const read = assetReader(dir);
  const assets = new Map();
  try {
    const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
    const buildId = (await readFile(join(dist, 'BUILD_ID'), 'utf8')).trim();
    if (!buildId || index.buildId !== buildId) throw Error('build ID mismatch');
    for (const [id, asset] of index.assets.entries()) {
      const { name, br, gzip } = asset;
      const hash = /(?:^|[./-])([a-f0-9]{16})\.(js|css)$/i.exec(name);
      if (!hash || ![br, gzip].every((n) => Number.isSafeInteger(n) && n > 0)) {
        throw Error('invalid asset index');
      }
      const type = hash[2] === 'css' ? 'text/css' : 'application/javascript';
      const entry = { id, br, gzip, type, etag: `W/"${hash[1]}"` };
      assets.set(prefix + name, entry);
      assets.set(prefix + name.split('/').map(encodeURIComponent).join('/'), entry);
    }
  } catch (err) {
    console.warn('Using Next.js for static assets:', err.message);
    return null;
  }

  return async function serve(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const { headers } = req;
    if (headers.range || headers['if-match'] || headers['if-unmodified-since'] || headers['if-modified-since'])
      return false;
    const asset = assets.get(req.url.split('?', 1)[0]);
    if (!asset) return false;

    const encoding = new Negotiator(req).encoding(encodings, { preferred: encodings });
    if (!encoding || encoding === 'identity') return false;
    let data;
    try {
      data = await read(`${asset.id}.${encoding}`, asset[encoding]);
    } catch {
      return false;
    }
    const common = {
      'Cache-Control': 'public, max-age=31536000, immutable',
      Vary: 'Accept-Encoding',
      ETag: asset.etag,
    };
    if (
      headers['if-none-match']
        ?.split(',')
        .some((tag) => tag.trim().replace(/^W\//, '') === asset.etag.slice(2) || tag.trim() === '*')
    ) {
      res.writeHead(304, common);
      res.end();
      return true;
    }

    res.writeHead(200, {
      ...common,
      'Content-Type': asset.type + '; charset=UTF-8',
      'Content-Encoding': encoding,
      'Content-Length': asset[encoding],
    });
    res.end(req.method === 'HEAD' ? undefined : data);
    return true;
  };
}
