// Guarda la lista de noticias leídas para que sea la misma en todos los dispositivos.
// Solo responde a quien tenga la clave; en el código está únicamente su huella (KEY_HASH).
const DAYS = 30, MAX_OPS = 500, MAX_BODY = 1_000_000;

async function authorized(request, env) {
  const key = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  const hex = [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
  return hex === env.KEY_HASH;
}

const text = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

function cleanEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const links = Array.isArray(e.links) ? e.links.filter(u => typeof u === 'string').slice(0, 60).map(u => u.slice(0, 1000)) : [];
  const at = Number(e.at);
  if (!Number.isFinite(at)) return null;
  return {title: text(e.title, 500), source: text(e.source, 100), link: text(e.link, 1000), links, at};
}

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.PANEL_ORIGIN, 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin',
    };
    const reply = (status, body) => Response.json(body, {status, headers: {...cors, 'Cache-Control': 'no-store'}});
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
    if (request.method !== 'POST') return new Response('Listo: la sincronización del panel de noticias está en marcha.',
      {headers: {'Content-Type': 'text/plain; charset=utf-8'}});
    if (!await authorized(request, env)) return reply(401, {error: 'clave'});

    const raw = await request.text();
    let ops;
    try { ops = JSON.parse(raw).ops; } catch {}
    if (raw.length > MAX_BODY || !Array.isArray(ops) || ops.length > MAX_OPS) return reply(400, {error: 'formato'});

    // Cada cambio es {id, entry}: con entry se marca como leída y sin ella vuelve a pendientes.
    // Lo devuelto a pendientes se conserva como baja para que otro dispositivo no lo reponga.
    const limit = Date.now() - DAYS * 864e5;
    const steps = [env.DB.prepare('CREATE TABLE IF NOT EXISTS leidas (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT)')];
    for (const op of ops) {
      const id = text(op?.id, 64);
      if (!id) continue;
      if (op.entry) {
        const entry = cleanEntry(op.entry);
        if (entry) steps.push(env.DB.prepare('INSERT INTO leidas (id, at, data) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING')
          .bind(id, entry.at, JSON.stringify(entry)));
      } else {
        steps.push(env.DB.prepare('INSERT INTO leidas (id, at, data) VALUES (?, ?, NULL) ON CONFLICT (id) DO UPDATE SET data = NULL')
          .bind(id, Date.now()));
      }
    }
    steps.push(env.DB.prepare('DELETE FROM leidas WHERE at < ?').bind(limit));
    steps.push(env.DB.prepare('SELECT id, data FROM leidas WHERE data IS NOT NULL ORDER BY at DESC LIMIT 2000'));
    const results = await env.DB.batch(steps);
    return reply(200, {read: results.at(-1).results.map(r => ({...JSON.parse(r.data), id: r.id}))});
  },
};
