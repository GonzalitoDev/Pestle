import { dbEnabled, db, insert, select, update } from './db.js';
import { PUBLIC_FEED_KEY, PUBLIC_FEED_SIZE, StoredPaste, ownerKey, pasteKey, redis } from './store.js';

/**
 * Where shared codes live.
 * - Supabase (table pestle_codigos) when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set: it is
 *   the main store, so /nuevo works even with no Redis at all.
 * - Otherwise Upstash Redis, as before (with the copy to Supabase when it is configured).
 */
export const pasteBackend: 'supabase' | 'redis' | null = dbEnabled ? 'supabase' : redis ? 'redis' : null;

const LIST_SIZE = 50;

interface PasteRow {
  id: string;
  owner_hash: string | null;
  titulo: string | null;
  contenido: string;
  lenguaje: string;
  publico: boolean;
  creado: string;
  vence: string | null;
}

const fromRow = (r: PasteRow): StoredPaste => ({
  id: r.id,
  title: r.titulo ?? undefined,
  content: r.contenido,
  language: r.lenguaje as StoredPaste['language'],
  ownerHash: r.owner_hash ?? undefined,
  createdAt: new Date(r.creado).getTime(),
  expiresAt: r.vence ? new Date(r.vence).getTime() : undefined,
  isPublic: r.publico,
});

const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
const alive = () => `borrado=is.null&or=${encodeURIComponent(`(vence.is.null,vence.gt."${new Date().toISOString()}")`)}`;
const COLUMNS = 'select=id,owner_hash,titulo,contenido,lenguaje,publico,creado,vence';

/** Saves a new code. Returns false if it could not be stored. */
export async function createPaste(paste: StoredPaste, ttl: number | null): Promise<boolean> {
  if (pasteBackend === 'supabase') {
    return insert('pestle_codigos', {
      id: paste.id,
      owner_hash: paste.ownerHash ?? null,
      titulo: paste.title ?? null,
      contenido: paste.content,
      lenguaje: paste.language,
      publico: paste.isPublic,
      creado: iso(paste.createdAt),
      vence: iso(paste.expiresAt),
    });
  }
  if (!redis) return false;
  const tx = redis.multi();
  tx.set(pasteKey(paste.id), paste, ttl ? { ex: ttl } : undefined);
  if (paste.ownerHash) tx.zadd(ownerKey(paste.ownerHash), { score: paste.createdAt, member: paste.id });
  if (paste.isPublic) {
    tx.zadd(PUBLIC_FEED_KEY, { score: paste.createdAt, member: paste.id });
    tx.zremrangebyrank(PUBLIC_FEED_KEY, 0, -(PUBLIC_FEED_SIZE + 1));
  }
  await tx.exec();
  await db.paste(paste);
  return true;
}

/** One code by id, or null if it doesn't exist, expired or was deleted. Throws if the store fails. */
export async function getPaste(id: string): Promise<StoredPaste | null> {
  if (pasteBackend === 'supabase') {
    const rows = await select<PasteRow>(`pestle_codigos?id=eq.${encodeURIComponent(id)}&${alive()}&${COLUMNS}`);
    if (!rows) throw new Error('No se pudo leer pestle_codigos');
    return rows[0] ? fromRow(rows[0]) : null;
  }
  return redis ? redis.get<StoredPaste>(pasteKey(id)) : null;
}

/** The latest public codes, or the latest codes of one owner. Throws if the store fails. */
export async function listPastes(ownerHash: string | null): Promise<StoredPaste[]> {
  if (pasteBackend === 'supabase') {
    const who = ownerHash ? `owner_hash=eq.${encodeURIComponent(ownerHash)}` : 'publico=eq.true';
    const rows = await select<PasteRow>(`pestle_codigos?${who}&${alive()}&${COLUMNS}&order=creado.desc&limit=${LIST_SIZE}`);
    if (!rows) throw new Error('No se pudo leer pestle_codigos');
    return rows.map(fromRow);
  }
  if (!redis) return [];
  const listKey = ownerHash ? ownerKey(ownerHash) : PUBLIC_FEED_KEY;
  const ids = await redis.zrange<string[]>(listKey, 0, LIST_SIZE - 1, { rev: true });
  if (ids.length === 0) return [];
  const pastes = await redis.mget<(StoredPaste | null)[]>(...ids.map(pasteKey));
  const expired = ids.filter((_, i) => !pastes[i]);
  if (expired.length) await redis.zrem(listKey, ...expired);
  return pastes.filter((p): p is StoredPaste => Boolean(p));
}

/** Deletes a code (in Supabase it is marked as deleted, so it stays in the history). */
export async function deletePaste(id: string, ownerHash: string): Promise<boolean> {
  if (pasteBackend === 'supabase') {
    return update('pestle_codigos', `id=eq.${encodeURIComponent(id)}`, { borrado: new Date().toISOString() });
  }
  if (!redis) return false;
  const tx = redis.multi();
  tx.del(pasteKey(id));
  tx.zrem(ownerKey(ownerHash), id);
  tx.zrem(PUBLIC_FEED_KEY, id);
  await tx.exec();
  await db.pasteDeleted(id);
  return true;
}
