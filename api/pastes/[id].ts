import {
  API_HEADERS,
  json,
  ownerHashFrom,
  preflight,
  rateLimit,
  safe,
  storageUnavailable,
  toPublic,
} from '../_lib/store.js';
import { deletePaste, getPaste, pasteBackend } from '../_lib/pastes.js';

function idFrom(request: Request) {
  const id = new URL(request.url).pathname.split('/').pop() ?? '';
  return /^[A-Za-z0-9]{1,32}$/.test(id) ? id : null;
}

/** Fetch a paste. Append ?raw=1 to get the content as plain text. */
export const GET = safe(async (request) => {
  if (!pasteBackend) return storageUnavailable();
  const limited = await rateLimit(request, 'read', 300, 60);
  if (limited) return limited;
  const id = idFrom(request);
  const paste = id ? await getPaste(id) : null;
  if (!paste) return json({ error: 'No encontrado' }, 404);

  if (new URL(request.url).searchParams.has('raw')) {
    return new Response(paste.content, {
      // text/plain + nosniff + sandbox CSP: pasted HTML/JS is shown as text, never executed.
      headers: { ...API_HEADERS, 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  return json(toPublic(paste, await ownerHashFrom(request)));
});

/** Delete a paste. Only its creator (matching x-owner-id) may do this. */
export const DELETE = safe(async (request) => {
  if (!pasteBackend) return storageUnavailable();
  const limited = await rateLimit(request, 'delete', 60, 600);
  if (limited) return limited;
  const id = idFrom(request);
  const paste = id ? await getPaste(id) : null;
  if (!id || !paste) return json({ error: 'No encontrado' }, 404);

  const ownerHash = await ownerHashFrom(request);
  if (!ownerHash || paste.ownerHash !== ownerHash) return json({ error: 'No tenés permiso para hacer eso' }, 403);

  if (!(await deletePaste(id, ownerHash))) return json({ error: 'No se pudo borrar. Probá de nuevo en un rato.' }, 503);
  return new Response(null, { status: 204, headers: API_HEADERS });
});

export const OPTIONS = preflight;
