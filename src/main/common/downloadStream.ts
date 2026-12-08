import { byteRange } from '../../modules/downloads/byteRange';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { pipeline } from 'node:stream';
import { getMainWindow } from './mainwin';
import { activeAccount, downloadsFor } from './downloads';
import { verifyNasRevision } from '../../modules/downloads/nas';

const mime: Record<string, string> = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    mkv: 'video/x-matroska', ts: 'video/mp2t', avi: 'video/x-msvideo', ogv: 'video/ogg',
};
interface Grant { key: string; id: string; token: string; origin: string; touched: number }
const grants = new Map<string, Grant>();
let listening: Promise<Server> | undefined;

export function resetStreamGrants(): void { grants.clear(); }

function streamServer(): Promise<Server> {
    if (listening) return listening;
    const server = createServer((req, res) => {
        const grant = grants.get((req.url || '').slice(1));
        if (!grant || !['GET','HEAD','OPTIONS'].includes(req.method || '')) { res.writeHead(404).end(); return; }
        const origin = req.headers.origin;
        if (origin && origin !== 'null' && origin !== grant.origin) { res.writeHead(403).end(); return; }
        try {
            const account = activeAccount();
            if (grant.key !== JSON.stringify([account.serverId, account.accountId])) { res.writeHead(403).end(); return; }
            res.setHeader('Access-Control-Allow-Origin', origin || grant.origin);
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Access-Control-Allow-Headers', 'Range, Authorization, Authx, Content-Type');
            res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
            res.setHeader('Cache-Control', 'private, no-store');
            if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
            const lib = downloadsFor(account), file = lib.localFile(grant.id);
            const task = lib.list().find(t => t.id === grant.id)!;
            grant.touched = Date.now();
            const size = task.receivedBytes, range = byteRange(req.headers.range, size);
            if (!range) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end(); return; }
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Length', range.end - range.start + 1);
            res.setHeader('Content-Type', mime[task.extension] || 'application/octet-stream');
            if (req.headers.range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
            res.writeHead(req.headers.range ? 206 : 200);
            if (req.method === 'HEAD') { res.end(); return; }
            pipeline(createReadStream(file, range), res, () => {});
        } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
    });
    listening = new Promise<Server>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.unref(); resolve(server); });
    }).catch(err => { listening = undefined; throw err; });
    return listening;
}

/** 只替换本机主窗口向其影视服务器请求的原片字节。字幕、转码、历史记录仍走原接口。 */
export async function cachedMediaURL(details: Electron.OnBeforeRequestListenerDetails): Promise<string | undefined> {
    const main = getMainWindow().webContents;
    if (main.id !== details.webContentsId || !['GET', 'HEAD'].includes(details.method)) return;
    const account = activeAccount(), origin = new URL(account.serverId).origin, url = new URL(details.url);
    if (url.origin !== origin || new URL(main.getURL()).origin !== origin || url.searchParams.has('direct_link_quality_index')) return;
    const guid = /^\/v\/api\/v1\/media\/range\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (!guid) return;
    const lib = downloadsFor(account), candidates = lib.list().filter(t => t.state === 'completed' && t.media.mediaGuid === guid);
    if (!candidates.length) return;
    const now = Date.now(), key = JSON.stringify([account.serverId, account.accountId]);
    for (const [token, g] of grants) if (now - g.touched > 15 * 60_000 || g.key !== key) grants.delete(token);
    const server = await streamServer(), addr = server.address();
    if (!addr || typeof addr === 'string') return;
    for (const task of candidates) {
        const prior = [...grants.values()].find(g => g.id === task.id && g.key === key);
        try {
            lib.localFile(task.id);
            if (!prior && !(await verifyNasRevision(account, task))) continue;
            const grant = prior || { key, id: task.id, origin, token: randomUUID(), touched: now };
            grants.set(grant.token, grant);
            return 'http://127.0.0.1:' + addr.port + '/' + grant.token;
        } catch { /* 文件已变更，保留原始在线播放请求。 */ }
    }
}
