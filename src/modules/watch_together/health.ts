import { roomCredentials, roomRequest } from './transport';

export function normalizeRoomAddress(input: string): string {
    if (typeof input !== 'string' || input.length > 2048 || !/^https?:\/\//i.test(input.trim()))
        throw new Error('请输入以 http:// 或 https:// 开头的服务器地址');
    const url = new URL(input.trim());
    if (url.username || url.password || url.search || url.hash)
        throw new Error('服务器地址不能包含账号、密码、查询参数或片段');
    return url.href.replace(/\/+$/, '');
}

export async function roomServiceVersion(address: string, serviceKey = ''): Promise<string> {
    const url = normalizeRoomAddress(address) + '/healthz';
    roomCredentials(new URL(url),serviceKey);
    let response: Response;
    try {
        response = await roomRequest(url, serviceKey, AbortSignal.timeout(6000));
    } catch { throw new Error('连接失败，请检查地址、证书和网络'); }
    if (response.status === 403) throw new Error('一起看连接密钥不正确');
    if (!response.ok) throw new Error('服务器返回 HTTP ' + response.status);
    const data = await response.json().catch(() => null);
    if (data?.service !== 'fntv-watch-together') throw new Error('这个地址不是一起看服务');
    if (data.version !== 1) throw new Error('服务协议不兼容，请更新客户端或服务端');
    if (data.rooms !== 1) throw new Error('请升级一起看服务，当前版本不支持房间');
    if (data.keyRequired && !serviceKey) throw new Error('请输入一起看连接密钥');
    return typeof data.release === 'string' && data.release ? data.release : '协议 v1';
}

export async function checkRoomService(baseUrl: string): Promise<boolean> {
    try { await roomServiceVersion(baseUrl); return true; } catch { return false; }
}
