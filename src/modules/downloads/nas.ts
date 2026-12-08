import * as http from 'node:http';
import * as https from 'node:https';
import { ApiService } from '../fn_api/api';
import type { FileInfo, PlayInfo } from '../fn_api/types';
import { genFnAuthx } from '../fn_api/request';
import { composeCookieHeader, getAccessCookieHeader } from '../fn_api/accessGrant';
import { isTrusted } from '../cert_trust';
import { videoExtension, type DownloadSource, type DownloadDetails } from './types';

export interface DownloadAccount { serverId: string; accountId: string; token: string }

function fileRevision(file: FileInfo): string {
    return [file.timestamp, file.file_birth_time, file.update_time].join('/');
}

export async function verifyNasRevision(account: DownloadAccount, source: DownloadSource): Promise<boolean> {
    const api = new ApiService(account.serverId, account.token);
    const streams = await api.getStreamList(source.media.itemGuid);
    if (!streams.success || !streams.data) throw new Error('暂时无法核对原文件版本，请稍后继续');
    const file = streams.data.files?.find(f => f.guid === source.media.mediaGuid);
    if (!file || file.size !== source.size || fileRevision(file) !== source.revision)
        throw new Error('服务端原文件已变化，请移除旧任务后重新下载');
    return source.size !== null && Number(file.timestamp) > 0;
}

export function describeVideo(info: PlayInfo): DownloadDetails {
    const item = info.item;
    const rawPoster = item.still_path || item.posters;
    // 封面只接受影视服务返回的图片键，不跟随外部地址。
    const poster = typeof rawPoster === 'string' && /^\/(?:[\w.-]+\/)*[\w.-]+\.(?:jpe?g|png|webp)$/i.test(rawPoster)
        && !rawPoster.includes('..') ? rawPoster : undefined;
    return {
        poster,
        episode: info.type === 'Episode' && item.tv_title ? {
            series: item.tv_title, seriesId: info.grand_guid || item.tv_title,
            season: item.season_number, number: item.episode_number, name: item.title,
        } : undefined,
        duration: Math.max(0, Number(item.duration) || 0),
        position: Math.max(0, Number(info.ts ?? item.watched_ts) || 0), watched: Boolean(item.is_watched),
    };
}

export async function resolveSource(account: DownloadAccount, id: string, sourceIndex: number): Promise<DownloadSource> {
    const api = new ApiService(account.serverId, account.token);
    const result = await api.getPlayInfo(id);
    if (!result.success || !result.data?.item) throw new Error('未能读取影片，请打开具体影片或单集后再试');
    const info = result.data;
    const itemGuid = info.item.play_item_guid || info.guid;
    const streams = await api.getStreamList(itemGuid);
    if (!streams.success || !streams.data) throw new Error('未能读取影片的原始文件');
    const guid = streams.data.video_streams?.[sourceIndex]?.media_guid || (!sourceIndex && info.media_guid);
    const file = streams.data.files?.find(f => f.guid === guid);
    if (!guid || !file) throw new Error('所选片源没有可下载的原始文件');
    const title = info.item.tv_title && info.type === 'Episode'
        ? info.item.tv_title + ' · 第' + info.item.season_number + '季 第' + info.item.episode_number + '集'
        : info.item.title;
    return {
        media: { serverId: account.serverId, itemGuid, mediaGuid: guid },
        details: describeVideo(info), title: title || '未命名影片', extension: videoExtension(file.path || ''),
        size: Number.isSafeInteger(file.size) && file.size > 0 ? file.size : null,
        revision: fileRevision(file),
    };
}

export async function openNasMedia(account: DownloadAccount, mediaGuid: string, range: Record<string, string>,
    signal: AbortSignal): Promise<http.IncomingMessage> {
    const api = new ApiService(account.serverId, account.token);
    let url = new URL(api.getVideoUrl(encodeURIComponent(mediaGuid)));
    const origin = url.origin;
    for (let redirects = 0; redirects <= 5; redirects++) {
        signal.throwIfAborted();
        const sameOrigin = url.origin === origin;
        const headers: Record<string, string> = { ...range, 'Accept-Encoding': 'identity' };
        if (sameOrigin) {
            headers.Authorization = account.token;
            headers.Cookie = composeCookieHeader(getAccessCookieHeader(account.serverId));
            headers.Authx = genFnAuthx(url.pathname + url.search);
        }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
            throw new Error('原文件地址无效');
        const transport = url.protocol === 'https:' ? https : http;
        const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
            const request = transport.get(url, {
                headers, signal,
                rejectUnauthorized: !(sameOrigin && isTrusted(account.serverId)),
            }, resolve);
            request.setTimeout(45000, () => request.destroy(new Error('传输超时，可继续下载')));
            request.on('error', reject);
        });
        if (![301, 302, 303, 307, 308].includes(response.statusCode || 0) || !response.headers.location) return response;
        const location = response.headers.location;
        response.destroy();
        url = new URL(location, url);
    }
    throw new Error('原文件重定向次数过多');
}
