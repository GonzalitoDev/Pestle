import { checkDb, dbConfig } from './_lib/db.js';
import { pasteBackend } from './_lib/pastes.js';
import { json, preflight, quickRedis, redis, redisEnvNames, safe } from './_lib/store.js';

export const GET = safe(async (request) => {
  // /api/health?supabase=1 also checks the permanent copy in Supabase (never shows the keys).
  if (new URL(request.url).searchParams.has('supabase')) {
    const check = await checkDb();
    return json({ supabase: { ...check, variables: dbConfig } }, check.ok ? 200 : 503);
  }
  // "pastes": whether shared codes (/nuevo, /explore, Mi Vault) are stored on the server, and where.
  // "storage": whether Redis works (progress, ranking, certificates still use it).
  const pastesOk = pasteBackend === 'supabase' ? (await checkDb()).ok : undefined;
  if (!redis) {
    const hint = redisEnvNames.some((k) => k === 'REDIS_URL' || k.endsWith('_REDIS_URL'))
      ? 'Found REDIS_URL only: connect "Upstash for Redis" (REST API), not a plain Redis database.'
      : redisEnvNames.length
        ? `Database variables found (${redisEnvNames.join(', ')}) but no REST URL + token pair.`
        : 'No database variables found. Connect Upstash for Redis in Vercel → Storage, then redeploy.';
    return json({ ok: true, storage: false, pastes: pastesOk ?? false, pastesBackend: pastesOk ? 'supabase' : null, hint });
  }
  let redisOk = false;
  try {
    await (quickRedis ?? redis).ping();
    redisOk = true;
  } catch {
    // Redis configured but not answering
  }
  const pastes = pastesOk ?? redisOk;
  return json(
    { ok: redisOk || pastes, storage: redisOk, pastes, pastesBackend: pastes ? pasteBackend : null },
    redisOk || pastes ? 200 : 503
  );
});

export const OPTIONS = preflight;
