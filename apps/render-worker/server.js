// 편집기 데모용 로컬 서버(의존성 없음). 실제 서비스에서는 NestJS API의 /edits·/renders와 렌더 워커가 이 역할을 나눈다.
//   node apps/render-worker/server.js   → http://localhost:8787/apps/editor/
// 제공: 정적 파일(저장소 루트), 업로드(POST /api/v1/uploads?name=), 편집 저장(/api/v1/edits), 렌더 큐(/api/v1/renders)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO, render, probe } from './render.js';

const PORT = +(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const UPLOADS = path.join(REPO, 'uploads'), RENDERS = path.join(REPO, 'uploads', 'renders');
fs.mkdirSync(RENDERS, { recursive: true });
const MAX_UPLOAD = 300 * 1024 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.ttf': 'font/ttf', '.cube': 'text/plain', '.svg': 'image/svg+xml' };
const OK_UPLOAD = new Set(['.mp4', '.mov', '.webm', '.m4a', '.mp3', '.wav', '.ogg', '.png', '.jpg', '.jpeg']);

const edits = new Map();   // id → { id, edl, version, updatedAt }
const renders = new Map(); // id → { id, editId, status, progress, url, error, createdAt }
const queue = [];
let busy = false;

const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > limit) { reject(Object.assign(new Error('너무 큼'), { code: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
});
const json = async req => JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString() || '{}');

function basicCheck(edl) {
  if (!edl || edl.version !== 1 || !Array.isArray(edl.main) || !edl.main.length) throw new Error('EDL 형식이 아님(version 1, main 필요)');
  for (const a of Object.values(edl.assets || {})) if (typeof a.src !== 'string' || a.src.includes('..')) throw new Error('자산 경로 오류');
}

async function pump() {
  if (busy || !queue.length) return;
  busy = true;
  const job = queue.shift();
  job.status = 'RUNNING'; job.startedAt = Date.now();
  try {
    const out = path.join(RENDERS, `${job.id}.mp4`);
    const r = await render(job.edl, out, { root: REPO, onProgress: p => (job.progress = Math.round(p * 100)) });
    Object.assign(job, { status: 'DONE', progress: 100, url: `/uploads/renders/${job.id}.mp4`, result: r });
  } catch (e) { Object.assign(job, { status: 'FAILED', error: e.message.slice(0, 1000) }); }
  delete job.edl; busy = false; pump();
}

async function api(req, res, url) {
  const p = url.pathname.replace(/^\/api\/v1/, '');
  if (req.method === 'POST' && p === '/uploads') {
    const ext = path.extname(url.searchParams.get('name') || '').toLowerCase();
    if (!OK_UPLOAD.has(ext)) return send(res, 400, { error: { code: 'BAD_TYPE', message: '지원하지 않는 형식' } });
    const buf = await readBody(req, MAX_UPLOAD);
    const name = `${crypto.randomUUID()}${ext}`; fs.writeFileSync(path.join(UPLOADS, name), buf);
    let info = {}; try { info = probe(path.join(UPLOADS, name)); } catch { /* 이미지 등 */ }
    return send(res, 201, { data: { src: `uploads/${name}`, ...info } });
  }
  if (p === '/edits' && req.method === 'POST') {
    const b = await json(req); basicCheck(b.edl);
    const id = crypto.randomUUID(); const e = { id, edl: b.edl, version: 1, updatedAt: new Date().toISOString() }; edits.set(id, e);
    return send(res, 201, { data: { id, version: 1 } });
  }
  let m = /^\/edits\/([\w-]+)$/.exec(p);
  if (m) {
    const e = edits.get(m[1]); if (!e) return send(res, 404, { error: { code: 'NOT_FOUND', message: '없음' } });
    if (req.method === 'GET') return send(res, 200, { data: e });
    if (req.method === 'PUT') {
      const b = await json(req); basicCheck(b.edl);
      if (b.version !== e.version) return send(res, 409, { error: { code: 'VERSION_CONFLICT', message: '다른 곳에서 먼저 저장됨' } });
      Object.assign(e, { edl: b.edl, version: e.version + 1, updatedAt: new Date().toISOString() }); return send(res, 200, { data: { id: e.id, version: e.version } });
    }
  }
  if (p === '/renders' && req.method === 'POST') {
    const b = await json(req);
    const edl = b.editId ? edits.get(b.editId)?.edl : b.edl; basicCheck(edl);
    const id = crypto.randomUUID(); const job = { id, editId: b.editId || null, status: 'QUEUED', progress: 0, createdAt: new Date().toISOString(), edl };
    renders.set(id, job); queue.push(job); pump();
    return send(res, 202, { data: { id, status: job.status } });
  }
  m = /^\/renders\/([\w-]+)$/.exec(p);
  if (m && req.method === 'GET') { const j = renders.get(m[1]); if (!j) return send(res, 404, { error: { code: 'NOT_FOUND', message: '없음' } }); const { edl, ...pub } = j; return send(res, 200, { data: pub }); }
  return send(res, 404, { error: { code: 'NOT_FOUND', message: p } });
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.resolve(REPO, '.' + p);
  if (!file.startsWith(REPO + path.sep) || file.includes(`${path.sep}.git`) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  const stat = fs.statSync(file), type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) { // 영상 탐색(seek)에 필요
    const start = range[1] ? +range[1] : 0, end = range[2] ? +range[2] : stat.size - 1;
    res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': stat.size, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try { if (url.pathname.startsWith('/api/v1/')) await api(req, res, url); else serveStatic(req, res, url); }
  catch (e) { send(res, e.code === 413 ? 413 : 400, { error: { code: 'BAD_REQUEST', message: e.message } }); }
}).listen(PORT, HOST, () => console.log(`MOVIA 편집기: http://${HOST}:${PORT}/apps/editor/`));
