'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_STATUS_BYTES = 16 * 1024;
const RENAME_BACKOFF_MS = [25, 50, 100, 200, 400];
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

const writeChains = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetry(tmpPath, targetPath) {
  let lastErr;
  for (let attempt = 0; attempt <= RENAME_BACKOFF_MS.length; attempt++) {
    try {
      await fsp.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !TRANSIENT_RENAME_CODES.has(err.code) || attempt === RENAME_BACKOFF_MS.length) {
        throw err;
      }
      await sleep(RENAME_BACKOFF_MS[attempt]);
    }
  }
  throw lastErr;
}

/**
 * Atomically writes JSON to `filePath` with per-file serialization, fsync, and Windows rename retries.
 */
function writeJsonAtomic(filePath, data) {
  const resolved = path.resolve(filePath);
  const prev = writeChains.get(resolved) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      const nonce = crypto.randomBytes(6).toString('hex');
      const tmpPath = `${resolved}.${process.pid}.${nonce}.tmp`;
      const payload = JSON.stringify(data, null, 2) + '\n';
      let fh = null;
      try {
        fh = await fsp.open(tmpPath, 'w', 0o600);
        await fh.writeFile(payload, 'utf8');
        await fh.sync();
        await fh.close();
        fh = null;
        await renameWithRetry(tmpPath, resolved);
      } catch (err) {
        if (fh) {
          try {
            await fh.close();
          } catch {
            // ignore close error on failure path
          }
        }
        try {
          await fsp.unlink(tmpPath);
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
    });

  const tracked = next.finally(() => {
    if (writeChains.get(resolved) === tracked) {
      writeChains.delete(resolved);
    }
  });
  writeChains.set(resolved, tracked);
  return tracked;
}

/**
 * Safely reads a JSON file with lstat symlink/type/size checks.
 * Returns `null` on ENOENT, invalid file type, symlink, oversized file, or JSON syntax error.
 */
async function readJsonSafe(filePath, maxBytes = MAX_CONFIG_BYTES) {
  let stat;
  try {
    stat = await fsp.lstat(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    return null;
  }
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

module.exports = {
  MAX_CONFIG_BYTES,
  MAX_STATUS_BYTES,
  RENAME_BACKOFF_MS,
  writeJsonAtomic,
  readJsonSafe,
};
