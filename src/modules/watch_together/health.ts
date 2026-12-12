export function normalizeRoomAddress(input: string): string {
    if (typeof input !== 'string' || input.length > 2048 || !/^https?:\/\//i.test(input.trim()))
        throw new Error('请输入以 http:// 或 https:// 开头的服务器地址');
    const url = new URL(input.trim());
    if (url.username || url.password || url.search || url.hash)
        throw new Error('服务器地址不能包含账号、密码、查询参数或片段');
    return url.href.replace(/\/+$/, '');
}

export async function roomServiceVersion(address: string): Promise<string> {
    const url = normalizeRoomAddress(address) + '/healthz';
    let response: Response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'error', credentials: 'omit' });
    } catch { throw new Error('连接失败，请检查地址、端口和网络'); }
    if (!response.ok) throw new Error('服务器返回 HTTP ' + response.status);
    const data = await response.json().catch(() => null);
    if (data?.service !== 'fntv-watch-together') throw new Error('这个地址不是一起看服务');
    if (data.version !== 1) throw new Error('服务协议不兼容，请更新客户端或服务端');
    if (data.rooms !== 1) throw new Error('请升级一起看服务，当前版本不支持房间');
    return typeof data.release === 'string' && data.release ? data.release : '协议 v1';
}

export async function checkRoomService(baseUrl: string): Promise<boolean> {
    try { await roomServiceVersion(baseUrl); return true; } catch { return false; }
}
