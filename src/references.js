import { randomBytes } from 'node:crypto';

// The remote process serves independent MCP requests. Possession of an unlisted,
// random handle grants access to one entry, even when teachers share a login URL.
export function referenceStore(limit, idBytes, now = Date.now, sceneLimit = 2) {
  const entries = new Map();
  // ID의 유효 기간과 함께 폐기한다. 큰 장면은 원격에서 한 건, 로컬에서 두 건만 유지한다.
  const drawings = new Map();
  function drop(id) {
    entries.delete(id);
    drawings.delete(id);
  }
  const ttl = 30 * 60 * 1000;
  function purge() {
    for (const [id, entry] of entries) {
      if (entry.expires > now()) break;
      drop(id);
    }
  }
  return {
    purge,
    put(value, prepared) {
      purge();
      if (entries.size >= limit) drop(entries.keys().next().value);
      const id = randomBytes(idBytes).toString('hex');
      entries.set(id, { value, expires: now() + ttl });
      if (prepared) {
        if (drawings.size >= sceneLimit) drawings.delete(drawings.keys().next().value);
        drawings.set(id,prepared);
      }
      return id;
    },
    drawings(id) {
      purge();
      return drawings.get(id);
    },
    get(id) {
      purge();
      return entries.get(id)?.value;
    },
  };
}

export function createReferences(remote = false) {
  return {
    previews: referenceStore(remote ? 128 : 16, remote ? 24 : 8, Date.now, remote ? 1 : 2),
    questions: referenceStore(remote ? 128 : 16, remote ? 24 : 8),
    datasets: referenceStore(remote ? 64 : 8, 24),
  };
}
