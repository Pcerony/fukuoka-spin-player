export const PACK_SIZE = 36;
const metadata = ({id, categoryCode, createdAt, durationSeconds}) => ({
  id, categoryCode: categoryCode ?? null, createdAt: createdAt ?? null, durationSeconds: durationSeconds ?? null,
});
const manifestResponse = entries => new Response(JSON.stringify(entries), {
  headers: {'Content-Type': 'application/json'},
});

export async function preparePack(cache, scope, {list, load, progress = () => {}}) {
  const manifest = new URL('.offline-audio/manifest', scope).href;
  const path = id => new URL('.offline-audio/' + encodeURIComponent(id), scope).href;
  const stored = await cache.match(manifest);
  let entries = stored ? await stored.json() : [];
  const intact = entries.length > 0 && (await Promise.all(entries.map(({id}) => cache.match(path(id))))).every(Boolean);
  if (!intact || entries.length !== PACK_SIZE) {
    const previous = entries;
    try {
      const candidates = (await list()).sort((a, b) => a.id.localeCompare(b.id));
      entries = [];
      progress(0);
      for (const entry of candidates) {
        const url = path(entry.id);
        if (!(await cache.match(url))) {
          let bytes;
          try { bytes = await load(entry); } catch { continue; }
          if (!bytes.byteLength) continue;
          await cache.put(url, new Response(bytes));
        }
        entries.push(metadata(entry));
        progress(entries.length);
        if (entries.length === PACK_SIZE) break;
      }
      if (entries.length !== PACK_SIZE) throw Error('Offline audio pack incomplete');
      await cache.put(manifest, manifestResponse(entries));
    } catch (error) {
      // Never replace a complete legacy pack with a partial download.
      if (!intact || previous.length !== 18) throw error;
      entries = previous;
    }
  } else if (entries.some(entry => !Object.hasOwn(entry, 'createdAt'))) {
    const catalog = await list().catch(() => null);
    if (catalog) {
      const byId = new Map(catalog.map(entry => [entry.id, entry]));
      entries = entries.map(entry => metadata(byId.get(entry.id) ?? entry));
      await cache.put(manifest, manifestResponse(entries));
    }
  }
  return {
    entries,
    async load({id}) {
      const response = await cache.match(path(id));
      if (!response) throw Error('Offline recording unavailable');
      return response.arrayBuffer();
    },
  };
}
