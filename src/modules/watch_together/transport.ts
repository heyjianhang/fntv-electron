import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';

export function roomCredentials(url: URL, input: string) {
    if (!input) return { secret: '', ca: undefined };
    if (typeof input !== 'string' || input.length > 8192) throw new Error('连接密钥格式有误');
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
        throw new Error('请使用 HTTPS 连接带密钥的一起看服务');
    if (/^[a-zA-Z0-9_-]{16,128}$/.test(input)) return { secret: input, ca: undefined };
    const parts = /^fntv1\.([a-zA-Z0-9_-]{16,128})\.([A-Za-z0-9+/]+=*)$/.exec(input);
    if (!parts || url.protocol !== 'https:') throw new Error('连接密钥格式有误');
    try {
        return { secret: parts[1], ca: new X509Certificate(Buffer.from(parts[2], 'base64')).toString() };
    } catch { throw new Error('配置中的证书无法识别'); }
}

// 导入的证书只用于这个一起看服务。保留证书链、域名和有效期检查，禁止跟随重定向。
export async function roomRequest(href: string, input: string, signal: AbortSignal,
    headers: Record<string,string> = {}, body?: string): Promise<Response> {
    const url = new URL(href);
    const { secret, ca } = roomCredentials(url, input);
    if (secret) headers['X-FNTV-Room-Key'] = secret;
    const method = body === undefined ? 'GET' : 'POST';
    if (!ca) return fetch(url, { method, headers, body, signal, redirect: 'error', credentials: 'omit' });
    return new Promise((resolve, reject) => {
        const req = request(url, { method, headers, signal, ca, rejectUnauthorized: true, agent: false }, res => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on('data', (data: Buffer) => {
                size += data.length;
                if (size > 4 * 1024 * 1024) res.destroy(new Error('房间响应过大'));
                else chunks.push(data);
            });
            res.on('error', reject);
            res.on('end', () => {
                const status = res.statusCode || 500;
                resolve(new Response([204,205,304].includes(status) ? null : Buffer.concat(chunks), {status}));
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}
