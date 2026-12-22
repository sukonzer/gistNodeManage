import { validateAdd, validateDelete, upsertNodes, deleteNodes } from './nodes.js';

const MAX_BODY = 65536;
const ATTEMPTS = 3;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const av = new Uint8Array(a);
  const bv = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < av.length; i++) diff |= av[i] ^ bv[i];
  return diff === 0;
}

function gistHeaders(env) {
  return {
    authorization: `Bearer ${env.GIST_TOKEN}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'gist-node-manage',
    'cache-control': 'no-cache',
  };
}

async function readGist(env, fetchImpl) {
  const resp = await fetchImpl(`https://api.github.com/gists/${encodeURIComponent(env.GIST_ID)}`, {
    headers: gistHeaders(env),
  });
  if (!resp.ok) throw new Error(`gist read failed: ${resp.status}`);
  const gist = await resp.json();
  const file = gist?.files?.[env.GIST_FILE || 'nodes'];
  if (!file) throw new Error('gist file not found');
  if (file.truncated && file.raw_url) {
    const raw = await fetchImpl(file.raw_url, { headers: gistHeaders(env) });
    if (!raw.ok) throw new Error(`gist raw read failed: ${raw.status}`);
    return raw.text();
  }
  return file.content ?? '';
}

async function writeGist(env, fetchImpl, content) {
  const resp = await fetchImpl(`https://api.github.com/gists/${encodeURIComponent(env.GIST_ID)}`, {
    method: 'PATCH',
    headers: { ...gistHeaders(env), 'content-type': 'application/json' },
    body: JSON.stringify({ files: { [env.GIST_FILE || 'nodes']: { content } } }),
  });
  if (!resp.ok) throw new Error(`gist write failed: ${resp.status}`);
}

async function applyChange(env, fetchImpl, change, verify) {
  let last = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const before = await readGist(env, fetchImpl);
    const result = change(before);
    if (result.content === before) return { ...result, changed: false };
    await writeGist(env, fetchImpl, result.content);
    const after = await readGist(env, fetchImpl);
    if (verify(after)) return { ...result, changed: true };
    last = result;
  }
  throw new Error(`gist write did not stick after ${ATTEMPTS} attempts (removed=${last?.removed ?? '?'})`);
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const { pathname } = new URL(request.url);
  if (request.method !== 'POST' || !['/api/add-nodes', '/api/delete-nodes'].includes(pathname)) {
    return json({ ok: false, error: 'not found' }, 404);
  }
  if (!env.REGISTER_TOKEN || !env.GIST_TOKEN || !env.GIST_ID) {
    return json({ ok: false, error: 'service misconfigured' }, 500);
  }
  const auth = request.headers.get('authorization') || '';
  const given = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  if (!(await tokenMatches(given, env.REGISTER_TOKEN))) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_BODY) return json({ ok: false, error: 'body too large' }, 413);

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: 'invalid JSON' }, 400);
  }

  try {
    if (pathname === '/api/add-nodes') {
      const err = validateAdd(payload);
      if (err) return json({ ok: false, error: err }, 400);
      const nodes = payload.nodes.map((line) => line.trim());
      const result = await applyChange(
        env,
        fetchImpl,
        (content) => upsertNodes(content, { source: payload.source, group: payload.group || '', nodes }),
        (content) => nodes.every((line) => content.split('\n').some((l) => l.trim() === line)),
      );
      return json({ ok: true, source: payload.source, added: result.added, removed: result.removed, changed: result.changed });
    }

    const err = validateDelete(payload);
    if (err) return json({ ok: false, error: err }, 400);
    const exact = (payload.nodes ?? []).map((line) => line.trim());
    const result = await applyChange(
      env,
      fetchImpl,
      (content) => deleteNodes(content, { source: payload.source, nodes: exact }),
      (content) => exact.every((line) => !content.split('\n').some((l) => l.trim() === line)),
    );
    return json({ ok: true, removed: result.removed, changed: result.changed });
  } catch (error) {
    return json({ ok: false, error: String(error?.message || error) }, 502);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
