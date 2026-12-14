import {createServer} from 'node:http';
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const MAX_BODY = 5 * 1024 * 1024;
const MAX_SESSIONS = 5;
const sessions = new Map();

function authorized(req, secret) {
  const parts = String(req.headers.authorization || '').split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) return false;
  const supplied = Buffer.from(parts[1]);
  const expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large'), {status: 413});
    chunks.push(chunk);
  }
  if (!size) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON body'), {status: 400}); }
}

function sendJson(res, status, value) {
  if (res.headersSent) return res.end();
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(JSON.stringify(value));
}

export function createDownloadUrl(filePath) {
  const root = path.resolve(process.env.STYK_OUTPUT_DIR || process.cwd());
  const absolute = path.resolve(filePath);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Downloads must be saved inside STYK_OUTPUT_DIR.');
  const secret = process.env.MCP_AUTH_TOKEN;
  const expires = Math.floor(Date.now() / 1000) + 20 * 60;
  const signature = createHmac('sha256', secret).update(`${relative}:${expires}`).digest('hex');
  let base = process.env.PUBLIC_BASE_URL || process.env.RAILWAY_PUBLIC_DOMAIN || '';
  if (base && !base.startsWith('https://') && !base.startsWith('http://')) base = `https://${base}`;
  if (!base) return undefined;
  if (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/files/${relative.split(path.sep).map(encodeURIComponent).join('/')}?expires=${expires}&sig=${signature}`;
}

export async function startHttpMcp(createMcpServer) {
  const secret = process.env.MCP_AUTH_TOKEN;
  if (!secret || secret.length < 32) {
    throw new Error('MCP_AUTH_TOKEN is required and must contain at least 32 characters.');
  }

  const httpServer = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/healthz') {
      return sendJson(res, 200, {ok: true, service: 'stykanimate-mcp'});
    }
    if (url.pathname.startsWith('/files/')) {
      if (req.method !== 'GET') return sendJson(res, 405, {error: 'Method not allowed'});
      try {
        const relative = url.pathname.slice('/files/').split('/').map(decodeURIComponent).join(path.sep);
        const root = path.resolve(process.env.STYK_OUTPUT_DIR || process.cwd());
        const target = path.resolve(root, relative);
        const rel = path.relative(root, target);
        const expires = Number(url.searchParams.get('expires'));
        const supplied = url.searchParams.get('sig') || '';
        const expected = createHmac('sha256', secret).update(`${rel}:${expires}`).digest('hex');
        const a = Buffer.from(supplied), b = Buffer.from(expected);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !Number.isSafeInteger(expires) ||
            expires < Math.floor(Date.now() / 1000) || expires > Math.floor(Date.now() / 1000) + 25 * 60 ||
            a.length !== b.length || !timingSafeEqual(a, b)) return sendJson(res, 403, {error: 'Invalid or expired download link'});
        const info = await stat(target);
        if (!info.isFile()) return sendJson(res, 404, {error: 'File not found'});
        const name = path.basename(target).replaceAll('"', '_').replaceAll(String.fromCharCode(13), '_').replaceAll(String.fromCharCode(10), '_');
        const type = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.webm') ? 'video/webm' :
          name.endsWith('.gif') ? 'image/gif' : name.endsWith('.styk') ? 'application/octet-stream' : 'application/octet-stream';
        res.writeHead(200, {'content-type': type, 'content-length': info.size,
          'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store'});
        createReadStream(target).pipe(res);
      } catch {
        return sendJson(res, 404, {error: 'File not found'});
      }
      return;
    }
    if (url.pathname !== '/mcp') return sendJson(res, 404, {error: 'Not found'});
    if (!['GET', 'POST', 'DELETE'].includes(req.method || '')) {
      res.setHeader('allow', 'GET, POST, DELETE');
      return sendJson(res, 405, {error: 'Method not allowed'});
    }
    if (!authorized(req, secret)) return sendJson(res, 401, {error: 'Unauthorized'});

    try {
      let body;
      if (req.method === 'POST') {
        if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
          return sendJson(res, 415, {error: 'Content-Type must be application/json'});
        }
        body = await readJson(req);
      }

      const sid = req.headers['mcp-session-id'];
      const entry = sid ? sessions.get(String(sid)) : undefined;

      if (!entry && !sid && req.method === 'POST' && body?.method === 'initialize') {
        if (sessions.size >= MAX_SESSIONS) return sendJson(res, 503, {error: 'Too many active MCP sessions'});
        const mcpServer = await createMcpServer();
        let newEntry;
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: id => sessions.set(id, newEntry),
        });
        newEntry = {transport, mcpServer, lastActive: Date.now()};
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
          void mcpServer.close().catch(error => console.error('[stykanimate-mcp] MCP close:', error));
        };
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, body);
        if (transport.sessionId) sessions.set(transport.sessionId, newEntry);
        return;
      }

      if (!entry) return sendJson(res, sid ? 404 : 400, {error: sid ? 'Unknown MCP session' : 'Initialize an MCP session first'});
      entry.lastActive = Date.now();
      await entry.transport.handleRequest(req, res, body);
    } catch (error) {
      console.error('[stykanimate-mcp] HTTP request failed:', error?.message || error);
      sendJson(res, error.status || 500, {error: error.status ? error.message : 'Internal server error'});
    }
  });

  const port = Number(process.env.PORT || 8080);
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '0.0.0.0', resolve);
  });
  console.error(`[stykanimate-mcp] Authenticated Streamable HTTP listening on 0.0.0.0:${port}/mcp`);
  return httpServer;
}
