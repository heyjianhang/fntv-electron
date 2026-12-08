import { readFile, writeFile } from 'node:fs/promises';
import axios from 'axios';
import type { PlayInfo } from '../../modules/fn_api/types';
import { ApiService } from '../../modules/fn_api/api';
import { composeCookieHeader, getAccessCookieHeader } from '../../modules/fn_api/accessGrant';
import { genFnAuthx, request, HttpMethod } from '../../modules/fn_api/request';
import { describeVideo, type DownloadAccount } from '../../modules/downloads/nas';
import type { DownloadLibrary } from '../../modules/downloads/library';
import { isTrusted } from '../../modules/cert_trust';
import { Agent } from 'node:https';

export async function readDownloadDetails(account: DownloadAccount, lib: DownloadLibrary, id: string) {
    const task = lib.list().find(t => t.id === id);
    if (!task) throw new Error('下载任务不存在');
    let details = task.details;
    try {
        const info = await request<PlayInfo>(account.serverId, '/v/api/v1/play/info', HttpMethod.POST, account.token,
            { item_guid: task.media.itemGuid }, undefined, undefined, 2500, 0);
        if (info.success && info.data?.item && !task.pendingPosition) {
            details = describeVideo(info.data);
            lib.updateDetails(id, details);
        }
    } catch { /* 离线时沿用本次下载的封面和观看进度。 */ }
    const file = lib.coverFile(id);
    let image: Buffer | undefined;
    try { image = await readFile(file); } catch { /* 首次显示封面。 */ }
    if (!image && details?.poster) {
        const url = new URL('/v/api/v1/sys/img' + details.poster, account.serverId);
        url.searchParams.set('w', '160');
        try {
            const res = await axios.get<ArrayBuffer>(url.href, {
                responseType: 'arraybuffer', timeout: 5000, maxContentLength: 512 * 1024, maxRedirects: 0,
                httpsAgent: new Agent({ rejectUnauthorized: !isTrusted(account.serverId) }),
                headers: { Authorization: account.token, Authx: genFnAuthx(url.pathname + url.search),
                    Cookie: composeCookieHeader(getAccessCookieHeader(account.serverId)) },
            });
            if (/^image\/(jpeg|png|webp)\b/i.test(String(res.headers['content-type'] || ''))) {
                image = Buffer.from(res.data);
                if (lib.list().some(t => t.id === id)) await writeFile(file, image, { mode: 0o600 });
            }
        } catch { /* 单张封面不可用时仍显示影片和操作。 */ }
    }
    let mime = 'jpeg';
    if (image?.[0] === 0x89) mime = 'png';
    if (image?.toString('ascii', 0, 4) === 'RIFF') mime = 'webp';
    return { details, cover: image ? 'data:image/' + mime + ';base64,' + image.toString('base64') : undefined };
}

const syncing = new WeakSet<DownloadLibrary>();
export async function syncDownloadPositions(account: DownloadAccount, lib: DownloadLibrary) {
    if (syncing.has(lib)) return;
    syncing.add(lib);
    try {
        const api = new ApiService(account.serverId, account.token);
        for (const task of lib.list()) {
            const checkpoint = task.pendingPosition;
            if (!checkpoint) continue;
            const info = await api.getPlayInfo(task.media.itemGuid);
            if (!info.success || !info.data) return;
            const result = await api.recordPlayStatus({ item_guid: task.media.itemGuid, media_guid: task.media.mediaGuid,
                video_guid: info.data.video_guid, audio_guid: info.data.audio_guid, subtitle_guid: info.data.subtitle_guid,
                play_link: new URL(account.serverId).hostname, ts: checkpoint.position, duration: checkpoint.duration });
            if (result.success) lib.acknowledgePosition(task.id, checkpoint);
        }
    } finally { syncing.delete(lib); }
}
