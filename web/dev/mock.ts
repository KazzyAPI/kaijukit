// Dev-only stand-in for the backend: mirrors the v2 shapes the UI uses, in memory.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const BASE = '/wiki/api/v2';
const USER = { email: 'admin@kaijukit.local', token: 'kk-dev-token', id: '1' };

interface Page {
  id: string;
  status: 'current' | 'draft' | 'trashed';
  title: string;
  spaceId: string;
  parentId: string | null;
  position: number;
  authorId: string;
  createdAt: string;
  version: { number: number; message: string; createdAt: string; authorId: string; minorEdit: boolean };
  body: string;
  draft?: { title: string; body: string };
  history: Page['version'][];
}
interface Space {
  id: string;
  key: string;
  name: string;
  type: string;
  status: string;
  authorId: string;
  createdAt: string;
  homepageId: string;
  description?: string;
}

const spaces: Space[] = [];
const pages: Page[] = [];
let seq = 1000;
const nid = () => String(++seq);
const now = () => new Date().toISOString();
const emptyBody = JSON.stringify({ version: 1, type: 'doc', content: [{ type: 'paragraph' }] });

class HttpError extends Error {
  constructor(public status: number, public detail: string) {
    super(detail);
  }
}

function newPage(p: { spaceId: string; title: string; parentId: string | null; status: Page['status']; body?: string }): Page {
  const v = { number: 1, message: '', createdAt: now(), authorId: USER.id, minorEdit: false };
  const siblings = pages.filter((x) => x.parentId === p.parentId && x.spaceId === p.spaceId);
  const page: Page = { id: nid(), authorId: USER.id, createdAt: now(), position: siblings.length, version: v, history: [v], body: p.body ?? emptyBody, ...p };
  pages.push(page);
  return page;
}

function checkTitle(spaceId: string, title: string, selfId?: string) {
  if (!title.trim()) throw new HttpError(400, 'Title is required.');
  if (pages.some((p) => p.spaceId === spaceId && p.status === 'current' && p.id !== selfId && p.title.toLowerCase() === title.toLowerCase()))
    throw new HttpError(400, `A page with the title "${title}" already exists in this space.`);
}

function pageJson(p: Page, getDraft: boolean) {
  const d = getDraft && p.draft;
  return {
    id: p.id,
    status: d ? 'draft' : p.status,
    title: d ? d.title : p.title,
    spaceId: p.spaceId,
    parentId: p.parentId ?? undefined,
    parentType: p.parentId ? 'page' : undefined,
    position: p.position,
    authorId: p.authorId,
    ownerId: p.authorId,
    createdAt: p.createdAt,
    version: p.version,
    body: { atlas_doc_format: { representation: 'atlas_doc_format', value: d ? d.body : p.body } },
    _links: { webui: `/spaces/${spaces.find((s) => s.id === p.spaceId)?.key}/pages/${p.id}`, base: '/wiki' },
  };
}
const bulk = (p: Page) => ({ ...pageJson(p, false), body: undefined });
const spaceJson = (s: Space) => ({ ...s, description: s.description ? { plain: { representation: 'plain', value: s.description } } : undefined, spaceOwnerId: s.authorId, _links: { webui: `/spaces/${s.key}` } });

function paged<T>(all: T[], q: URLSearchParams, url: string) {
  const limit = Math.min(250, Number(q.get('limit') ?? 25) || 25);
  const off = Number(q.get('cursor') ?? 0) || 0;
  const results = all.slice(off, off + limit);
  const next = off + limit < all.length ? `${BASE}${url}?${new URLSearchParams({ ...Object.fromEntries(q), cursor: String(off + limit) })}` : undefined;
  return { results, _links: next ? { next, base: '/wiki' } : { base: '/wiki' } };
}

const byPos = (a: Page, b: Page) => a.position - b.position || a.title.localeCompare(b.title);
const getPage = (id?: string) => pages.find((p) => p.id === id && p.status !== 'trashed') ?? (() => { throw new HttpError(404, 'Page not found.'); })();
const live = (p: Page) => p.status === 'current';

function ancestors(p: Page): Page[] {
  const out: Page[] = [];
  for (let c = p; c.parentId; ) {
    const parent = pages.find((x) => x.id === c.parentId);
    if (!parent) break;
    out.unshift(parent);
    c = parent;
  }
  return out;
}

const descendantsOf = (id: string): Page[] => pages.filter((p) => p.parentId === id && live(p)).flatMap((p) => [p, ...descendantsOf(p.id)]);

function route(method: string, path: string, q: URLSearchParams, body: Record<string, any>): [number, unknown?] {
  let m: RegExpMatchArray | null;
  if (path === '/spaces' && method === 'GET') {
    const keys = q.getAll('keys');
    const status = q.get('status') ?? 'current';
    return [200, paged(spaces.filter((s) => (!keys.length || keys.includes(s.key)) && s.status === status).map(spaceJson), q, path)];
  }
  if (path === '/spaces' && method === 'POST') {
    const name = String(body.name ?? '').trim();
    const key = String(body.key ?? '').trim();
    if (!name) throw new HttpError(400, 'Space name is required.');
    if (!/^[A-Za-z0-9]{1,255}$/.test(key)) throw new HttpError(400, 'Space key may only contain letters and numbers.');
    if (spaces.some((s) => s.key.toLowerCase() === key.toLowerCase())) throw new HttpError(400, `A space with the key ${key} already exists.`);
    const s: Space = { id: nid(), key, name, type: 'global', status: 'current', authorId: USER.id, createdAt: now(), homepageId: '', description: body.description?.value };
    spaces.push(s);
    s.homepageId = newPage({ spaceId: s.id, title: name, parentId: null, status: 'current' }).id;
    return [201, spaceJson(s)];
  }
  if ((m = path.match(/^\/spaces\/(\d+)$/)) && method === 'GET') {
    const s = spaces.find((x) => x.id === m![1]);
    if (!s) throw new HttpError(404, 'Space not found.');
    return [200, spaceJson(s)];
  }
  if ((m = path.match(/^\/spaces\/(\d+)\/pages$/)) && method === 'GET') {
    const root = q.get('depth') === 'root';
    return [200, paged(pages.filter((p) => p.spaceId === m![1] && live(p) && (!root || !p.parentId)).sort(byPos).map(bulk), q, path)];
  }
  if (path === '/pages' && method === 'GET') {
    const ids = q.getAll('id');
    const spaceIds = q.getAll('space-id');
    const title = q.get('title');
    const list = pages.filter((p) => live(p) && (!ids.length || ids.includes(p.id)) && (!spaceIds.length || spaceIds.includes(p.spaceId)) && (title === null || p.title === title));
    if (q.get('sort') === '-modified-date') list.sort((a, b) => b.version.createdAt.localeCompare(a.version.createdAt));
    return [200, paged(list.map(bulk), q, path)];
  }
  if (path === '/users-bulk' && method === 'POST') {
    const ids: string[] = Array.isArray(body.accountIds) ? body.accountIds : [];
    if (!ids.length) throw new HttpError(400, 'accountIds is required.');
    return [200, { results: ids.filter((i) => i === USER.id).map((i) => ({ accountId: i, accountType: 'standard', email: USER.email, publicName: 'Admin', displayName: 'Ada Admin' })), _links: { base: '/wiki' } }];
  }
  if (path === '/pages' && method === 'POST') {
    const status = body.status === 'draft' ? 'draft' : 'current';
    if (!spaces.some((s) => s.id === body.spaceId)) throw new HttpError(404, 'Space not found.');
    if (status === 'current') checkTitle(body.spaceId, body.title ?? '');
    return [200, pageJson(newPage({ spaceId: body.spaceId, title: body.title ?? '', parentId: body.parentId ?? null, status, body: body.body ? bodyAdf(body.body) : undefined }), false)];
  }
  if ((m = path.match(/^\/pages\/(\d+)$/))) {
    const p = method === 'GET' || method === 'PUT' || method === 'DELETE' ? getPage(m[1]) : null;
    if (!p) throw new HttpError(405, 'Method not allowed.');
    if (method === 'GET') return [200, pageJson(p, q.get('get-draft') === 'true')];
    if (method === 'DELETE') {
      if (q.get('draft') === 'true' && p.status === 'current') delete p.draft;
      else p.status = 'trashed';
      return [204];
    }
    const next = body.version?.number as number;
    const expected = p.version.number + 1;
    if (next !== expected) throw new HttpError(409, `version.number must be ${expected}, got ${next}`);
    const draft = body.status === 'draft';
    if (draft && p.status === 'current') throw new HttpError(400, 'a published page cannot become a draft');
    if (!draft) checkTitle(p.spaceId, body.title, p.id);
    const v = { number: next, message: body.version?.message ?? '', createdAt: now(), authorId: USER.id, minorEdit: false };
    p.version = v;
    p.history.push(v);
    Object.assign(p, { status: draft ? 'draft' : 'current', title: body.title, body: body.body.value });
    return [200, pageJson(p, draft)];
  }
  if ((m = path.match(/^\/pages\/(\d+)\/(direct-children|children)$/)) && method === 'GET') {
    const kids = pages.filter((p) => p.parentId === getPage(m![1]).id && live(p)).sort(byPos);
    return [200, paged(kids.map((p) => ({ id: p.id, status: 'current', title: p.title, type: 'page', spaceId: p.spaceId, childPosition: p.position })), q, path)];
  }
  if ((m = path.match(/^\/pages\/(\d+)\/descendants$/)) && method === 'GET') return [200, paged(descendantsOf(getPage(m[1]).id).map((p) => ({ id: p.id, status: 'current', title: p.title, type: 'page', parentId: p.parentId })), q, path)];
  if ((m = path.match(/^\/pages\/(\d+)\/ancestors$/)) && method === 'GET') return [200, paged(ancestors(getPage(m[1])).map((p) => ({ id: p.id, type: 'page' })), q, path)];
  if ((m = path.match(/^\/pages\/(\d+)\/restriction-state$/)) && method === 'GET') { getPage(m[1]); return [200, { state: 'OPEN' }]; }
  if ((m = path.match(/^\/pages\/(\d+)\/versions$/)) && method === 'GET') return [200, paged([...getPage(m[1]).history].reverse(), q, path)];
  throw new HttpError(404, 'No such endpoint.');
}

function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function send(res: ServerResponse, status: number, data?: unknown) {
  res.statusCode = status;
  if (data === undefined) return res.end();
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(data));
}

const V1 = '/wiki/rest/api';
const KK = '/wiki/rest/kk/v1';
const plainText = (body: string) => (body.match(/"text":"([^"]*)"/g) ?? []).map((t) => t.slice(8, -1)).join(' ');
const files = new Map<string, { name: string; type: string; data: Buffer }>();

function readRaw(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

// Mirrors the attachment upload and download endpoints in docs/parity until the real endpoint exists; the multipart parse only handles the single `file` part the UI sends.
function parseFilePart(raw: Buffer, contentType: string) {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1];
  if (!boundary) return null;
  for (const part of raw.toString('latin1').split(`--${boundary}`)) {
    const head = /content-disposition: form-data; name="file"; filename="([^"]*)"\r\ncontent-type: ([^\r]*)\r\n\r\n/i.exec(part);
    if (!head) continue;
    const start = raw.indexOf(Buffer.from(part, 'latin1')) + head.index + head[0].length;
    return { name: Buffer.from(head[1]!, 'latin1').toString('utf8'), type: head[2]!, data: raw.subarray(start, start + part.length - head.index - head[0].length - 2) };
  }
  return null;
}

// kaijukit notification endpoints; `POST /wiki/api/v2/__notify` seeds one for the page named by `pageId`.
interface Notice {
  id: string;
  read: boolean;
  pageId: string;
  kind: string;
  createdAt: string;
}
const notices: Notice[] = [];
function kkRoute(method: string, path: string, q: URLSearchParams): [number, unknown?] {
  const unread = notices.filter((n) => !n.read);
  if (path === '/notifications/unread-count') return [200, { count: unread.length }];
  if (path === '/notifications/read-all' && method === 'POST') return notices.forEach((n) => (n.read = true)), [204];
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/notifications\/(\d+)\/read$/)) && method === 'POST') {
    const n = notices.find((x) => x.id === m![1]);
    if (!n) return [404, { message: 'notification not found' }];
    n.read = true;
    return [204];
  }
  if (path === '/notifications') {
    const start = Number(q.get('start') ?? 0);
    const limit = Number(q.get('limit') ?? 25);
    const items = [...notices].reverse().slice(start, start + limit).flatMap((n) => {
      const p = pages.find((x) => x.id === n.pageId);
      const sp = spaces.find((x) => x.id === p?.spaceId);
      return p && sp ? [{ id: n.id, kind: n.kind, read: n.read, createdAt: n.createdAt, actor: { accountId: '2', displayName: 'Bob Reader' }, content: { id: p.id, type: 'page', title: p.title, spaceKey: sp.key } }] : [];
    });
    return [200, { results: items, start, limit, size: items.length }];
  }
  return [404, { message: 'No such endpoint.' }];
}

// Minimal stand-ins for the v1 search and current-user endpoints: substring match on `title ~ "x"` / `text ~ "x"` clauses only.
function v1Json(url: URL, path: string): unknown {
  if (path === '/user/current') return { type: 'known', accountId: USER.id, accountType: 'standard', email: USER.email, publicName: 'Admin', displayName: 'Ada Admin' };
  const cql = url.searchParams.get('cql') ?? '';
  const term = /~ "((?:[^"\\]|\\.)*)"/.exec(cql)?.[1]?.toLowerCase() ?? '';
  if (path === '/user/bulk') {
    const ids = url.searchParams.getAll('accountId');
    return { results: ids.filter((i) => i === USER.id).map((i) => ({ type: 'known', accountId: i, accountType: 'standard', email: USER.email, publicName: 'Admin', displayName: 'Ada Admin' })), start: 0, limit: ids.length, size: ids.length ? 1 : 0 };
  }
  if (path === '/search/user') return { results: 'ada admin'.includes(term) ? [{ user: { accountId: USER.id, displayName: 'Ada Admin' } }] : [] };
  const hits = pages.filter((p) => live(p) && (p.title.toLowerCase().includes(term) || plainText(p.body).toLowerCase().includes(term)));
  return {
    results: hits.map((p) => {
      const s = spaces.find((x) => x.id === p.spaceId)!;
      return { title: p.title, excerpt: plainText(p.body), lastModified: p.version.createdAt, content: { id: p.id, type: 'page', space: { key: s.key, name: s.name } } };
    }),
  };
}

// Templates: bodies are stored as ADF; storage is a paragraph-only stand-in (`<p>text</p>`), enough for the create-from-template round trip.
interface Template {
  id: string;
  name: string;
  description: string;
  labels: { name: string }[];
  spaceKey?: string;
  adf: string;
}
const templates: Template[] = [];
const toStorage = (adf: string) => `<p>${plainText(adf)}</p>`;
const fromStorage = (xml: string) => JSON.stringify({ version: 1, type: 'doc', content: [...xml.matchAll(/<p>(.*?)<\/p>/g)].map((m) => ({ type: 'paragraph', content: [{ type: 'text', text: m[1] }] })) });
const bodyAdf = (b: { representation?: string; value?: string }) => (b.representation === 'storage' ? fromStorage(b.value ?? '') : (b.value ?? emptyBody));
const templateJson = (t: Template, withBody: boolean) => ({
  templateId: t.id,
  name: t.name,
  description: t.description,
  labels: t.labels,
  templateType: 'page',
  space: t.spaceKey ? { key: t.spaceKey } : undefined,
  body: withBody ? { storage: { representation: 'storage', value: toStorage(t.adf) } } : undefined,
});
async function templateApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname.slice(V1.length);
  const [email, token] = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':');
  if (email !== USER.email || token !== USER.token) return send(res, 401, { message: 'Authentication failed.' }), true;
  const withBody = url.searchParams.getAll('templateExpand').includes('body');
  const m = path.match(/^\/template\/(\d+)$/);
  if (path === '/template/page' && req.method === 'GET') {
    const key = url.searchParams.get('spaceKey') ?? undefined;
    const rows = templates.filter((t) => t.spaceKey === key).sort((a, b) => a.name.localeCompare(b.name));
    return send(res, 200, { results: rows.map((t) => templateJson(t, withBody)), start: 0, limit: 250, size: rows.length }), true;
  }
  if (m && req.method === 'GET') {
    const t = templates.find((x) => x.id === m[1]);
    return t ? send(res, 200, templateJson(t, withBody)) : send(res, 404, { message: 'template not found' }), true;
  }
  if (m && req.method === 'DELETE') {
    const i = templates.findIndex((x) => x.id === m[1]);
    if (i < 0) return send(res, 404, { message: 'template not found' }), true;
    templates.splice(i, 1);
    return send(res, 204), true;
  }
  if (path === '/template' && (req.method === 'POST' || req.method === 'PUT')) {
    const b = await readBody(req);
    if (!String(b.name ?? '').trim()) return send(res, 400, { message: 'name must be 1 to 255 characters' }), true;
    const fields = { name: String(b.name).trim(), description: b.description ?? '', labels: (b.labels ?? []).map((l: { name: string }) => ({ name: l.name })), spaceKey: b.space?.key as string | undefined, adf: bodyAdf(b.body?.atlas_doc_format ?? b.body?.storage ?? b.body ?? {}) };
    if (req.method === 'POST') {
      const t = { id: nid(), ...fields };
      templates.push(t);
      return send(res, 200, templateJson(t, true)), true;
    }
    const t = templates.find((x) => x.id === b.templateId);
    if (!t) return send(res, 404, { message: 'template not found' }), true;
    Object.assign(t, fields);
    return send(res, 200, templateJson(t, true)), true;
  }
  return false;
}

async function attachments(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const m = path.match(/^\/content\/(\d+)\/child\/attachment(?:\/(\w+)\/download)?$/);
  if (!m) return false;
  const auth = req.headers.authorization ?? '';
  const [email, token] = Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString().split(':');
  if (email !== USER.email || token !== USER.token) return send(res, 401, { message: 'Authentication failed.' }), true;
  if (m[2] && req.method === 'GET') {
    const f = files.get(`${m[1]}/${m[2]}`);
    if (!f) return send(res, 404, { message: 'Not found.' }), true;
    res.setHeader('content-type', f.type);
    res.end(f.data);
    return true;
  }
  if (req.method === 'POST') {
    const f = parseFilePart(await readRaw(req), req.headers['content-type'] ?? '');
    if (!f) return send(res, 400, { message: 'file is required.' }), true;
    const id = `att${nid()}`;
    files.set(`${m[1]}/${id}`, f);
    send(res, 200, { results: [{ id, type: 'attachment', status: 'current', title: f.name, extensions: { mediaType: f.type, fileSize: f.data.length } }], size: 1 });
    return true;
  }
  return false;
}

export function mockApi(): Plugin {
  return {
    name: 'kk-mock-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://x');
        const v1 = url.pathname.startsWith(V1 + '/') ? url.pathname.slice(V1.length) : '';
        if (['/search', '/search/user', '/user/current', '/user/bulk'].includes(v1)) return send(res, 200, v1Json(url, v1));
        if (url.pathname.startsWith(KK + '/')) return send(res, ...kkRoute(req.method ?? 'GET', url.pathname.slice(KK.length), url.searchParams));
        const tree = url.pathname.match(/^\/wiki\/rest\/api\/content\/(\d+)\/pageTree$/);
        if (tree && req.method === 'DELETE') {
          const root = pages.find((p) => p.id === tree[1] && p.status !== 'trashed');
          if (!root) return send(res, 404, { message: 'content not found' });
          for (const p of [root, ...descendantsOf(root.id)]) p.status = 'trashed';
          return send(res, 202, { id: nid(), links: { status: '/rest/api/longtask/1' } });
        }
        if (url.pathname.startsWith(V1 + '/template') && (await templateApi(req, res, url))) return;
        if (url.pathname.startsWith(V1 + '/') && (await attachments(req, res, url.pathname.slice(V1.length)))) return;
        if (!url.pathname.startsWith(BASE + '/')) return next();
        if (url.pathname === BASE + '/__reset') {
          spaces.length = 0;
          pages.length = 0;
          notices.length = 0;
          templates.length = 0;
          return send(res, 204);
        }
        if (url.pathname === BASE + '/__notify') {
          const b = await readBody(req);
          notices.push({ id: nid(), read: false, pageId: String(b.pageId), kind: b.kind ?? 'content.updated', createdAt: now() });
          return send(res, 204);
        }
        const fail = (status: number, detail: string) => send(res, status, { errors: [{ status, code: status === 401 ? 'UNAUTHORIZED' : 'ERROR', title: detail, detail }] });
        const auth = req.headers.authorization ?? '';
        const [email, token] = Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString().split(':');
        if (email !== USER.email || token !== USER.token) return fail(401, 'Authentication failed.');
        try {
          const [status, data] = route(req.method ?? 'GET', url.pathname.slice(BASE.length), url.searchParams, await readBody(req));
          send(res, status, data);
        } catch (e) {
          if (e instanceof HttpError) fail(e.status, e.detail);
          else throw e;
        }
      });
    },
  };
}
