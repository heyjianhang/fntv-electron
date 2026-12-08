import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { app, dialog, shell, type IpcMainInvokeEvent } from 'electron';
import { registerHandler } from '../core/ipcHandler';
import { getMainWindow } from '../../common/mainwin';
import { activeAccount, defaultDownloadDirectory, downloadsPage, openOfflineDownloads, downloadsFor, isDownloadsPage, playDownload } from '../../common/downloads';
import { getInstance as getInterceptor } from '../core/interceptor';
import { cachedMediaURL, resetStreamGrants } from '../../common/downloadStream';
import { readDownloadDetails, syncDownloadPositions } from '../../common/downloadDetails';
import { ApiService } from '../../../modules/fn_api/api';
import { playMedia, useConfiguredMpv } from './media';
import { readDownloadDirectory, saveDownloadDirectory } from '../../../modules/downloads/storage';
import { resolveSource } from '../../../modules/downloads/nas';

function fromLibrary(event: IpcMainInvokeEvent) {
    const account = activeAccount();
    if (event.sender !== getMainWindow().webContents || event.senderFrame !== event.sender.mainFrame ||
        new URL(event.senderFrame.url).origin !== new URL(account.serverId).origin) throw new Error('请在当前影视服务器中操作');
    return account;
}

function accountScope(account: ReturnType<typeof activeAccount>): string {
    return createHash('sha256').update(JSON.stringify([account.serverId, account.accountId])).digest('hex');
}

function validGuid(id: unknown): id is string {
    return typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
}

export function init(): void {
    const contents = getMainWindow().webContents;
    contents.on('did-start-navigation', (_event, _url, _sameDocument, mainFrame) => {
        if (mainFrame) resetStreamGrants();
    });
    contents.on('did-finish-load', () => {
        try {
            const account = activeAccount();
            if (new URL(contents.getURL()).origin === new URL(account.serverId).origin)
                void syncDownloadPositions(account, downloadsFor(account)).catch(() => {});
        } catch { /* 登录页没有活动账户。 */ }
    });

    registerHandler('downloads:sync', async (event: IpcMainInvokeEvent) => {
        if (!isDownloadsPage(event)) throw new Error('请求来源无效');
        const account = activeAccount();
        await syncDownloadPositions(account, downloadsFor(account));
    }, { useHandle: true });
    registerHandler('downloads:position', (event: IpcMainInvokeEvent, id: string, ts: number, duration: number) => {
        if (!isDownloadsPage(event) || event.senderFrame?.url !== pathToFileURL(downloadsPage).href) throw new Error('请求来源无效');
        downloadsFor(activeAccount()).savePosition(id, ts, duration);
    }, { useHandle: true });
    getInterceptor().registerBeforeRequest({ urls: ['http://*/v/api/v1/media/range/*', 'https://*/v/api/v1/media/range/*'] },
        (details, callback) => { cachedMediaURL(details).then(url => callback(url ? { redirectURL: url } : {}), () => callback({})); },
        'downloaded-original');
    registerHandler('downloads:return', async (event: IpcMainInvokeEvent) => {
        if (!isDownloadsPage(event)) throw new Error('请求来源无效');
        await getMainWindow().loadURL(new URL('/v/', activeAccount().serverId).href);
    }, { useHandle: true });

    registerHandler('downloads:storage', async (event: IpcMainInvokeEvent, action: string) => {
        function checkSource() {
            if (isDownloadsPage(event)) return activeAccount();
            const account = fromLibrary(event);
            if (!/^\/v\/settings(?:\/|$)/.test(new URL(event.senderFrame!.url).pathname)) throw new Error('请在下载设置中操作');
            return account;
        }
        const account = checkSource();
        const profile = app.getPath('userData');
        const previous = readDownloadDirectory(profile);
        if (action === 'choose') {
            const result = await dialog.showOpenDialog(getMainWindow(), {
                title: '选择下载存放位置', defaultPath: previous || app.getPath('downloads'),
                properties: ['openDirectory', 'createDirectory'],
            });
            if (!result.canceled && result.filePaths.length) {
                if (accountScope(checkSource()) !== accountScope(account)) throw new Error('影视账户已切换');
                saveDownloadDirectory(profile, result.filePaths[0]);
            }
        } else if (action === 'reset') saveDownloadDirectory(profile, null);
        else if (action !== 'read') throw new Error('未知的下载设置操作');
        const custom = readDownloadDirectory(profile);
        return { path: custom || defaultDownloadDirectory(account), custom: Boolean(custom) };
    }, { useHandle: true });

    registerHandler('downloads:seasons', async (event: IpcMainInvokeEvent, id: string) => {
        const account = fromLibrary(event);
        if (!validGuid(id)) throw new Error('无效的剧集标识');
        const api = new ApiService(account.serverId, account.token);
        const item = (await api.getLibraryItem(id)).data;
        if (!item) throw new Error('未能读取剧集信息');
        const season = item.type === 'Episode' ? (await api.getLibraryItem(item.parent_guid)).data
            : item.type === 'Season' ? item : undefined;
        if (item.type === 'Episode' && !season) throw new Error('未能读取该季的信息');
        const show = season ? season.parent_guid : id;
        const result = await api.getSeasonList(show);
        if (!result.success || !Array.isArray(result.data)) throw new Error('未能读取分季列表，请重试');
        return { scope: accountScope(account), title: item.tv_title || item.title, season: season?.guid, episode: item.type === 'Episode' ? id : undefined,
            seasons: result.data.map(s => ({ id: s.guid, number: s.season_number, name: s.title })) };
    }, { useHandle: true });

    registerHandler('downloads:episodes', async (event: IpcMainInvokeEvent, id: string) => {
        const account = fromLibrary(event);
        if (!validGuid(id)) throw new Error('无效的季标识');
        const result = await new ApiService(account.serverId, account.token).getEpisodeList(id);
        if (!result.success || !Array.isArray(result.data)) throw new Error('未能读取该季集数，请重试');
        return result.data.map(e => ({ id: e.guid, number: e.episode_number, name: e.title }));
    }, { useHandle: true });

    registerHandler('downloads:states', (event: IpcMainInvokeEvent, ids: string[]) => {
        const account = fromLibrary(event);
        if (!Array.isArray(ids) || !ids.every(validGuid)) throw new Error('无效的影片标识');
        const wanted = new Set(ids);
        const states: Record<string, string> = Object.create(null);
        for (const task of downloadsFor(account).list()) {
            const id = task.media.itemGuid;
            if (wanted.has(id) && (!states[id] || task.state === 'completed')) states[id] = task.state;
        }
        return states;
    }, { useHandle: true });

    registerHandler('downloads:add', async (event: IpcMainInvokeEvent, id: string, sourceIndex: number, scope?: string) => {
        const account = fromLibrary(event);
        if (scope !== undefined && scope !== accountScope(account)) throw new Error('影视账户已切换，请重新选择剧集');
        if (!validGuid(id) || !Number.isSafeInteger(sourceIndex) || sourceIndex < 0)
            throw new Error('无效的影片标识');
        const source = await resolveSource(account, id, sourceIndex);
        const latest = fromLibrary(event);
        if (latest.accountId !== account.accountId || latest.serverId !== account.serverId) throw new Error('影视账户已切换');
        const library = downloadsFor(latest);
        const current = library.find(source);
        if (current) return { existing: true, state: current.state };
        library.add(source, readDownloadDirectory(app.getPath('userData')));
        return { existing: false, state: 'queued' };

    }, { useHandle: true });

    registerHandler('downloads:details', (event: IpcMainInvokeEvent, id: string) => {
        if (!isDownloadsPage(event) || typeof id !== 'string') throw new Error('请求来源无效');
        const account = activeAccount();
        return readDownloadDetails(account, downloadsFor(account), id);
    }, { useHandle: true });

    registerHandler('downloads:list', (event: IpcMainInvokeEvent) => {
        if (!isDownloadsPage(event)) throw new Error('请求来源无效');
        const items = downloadsFor(activeAccount()).list();
        return items.map(({ id, title, state, receivedBytes, totalBytes, message, extension, details }) =>
            ({ id, title, state, receivedBytes, totalBytes, message, extension, details }));
    }, { useHandle: true });

    registerHandler('downloads:action', async (event: IpcMainInvokeEvent, id: string, action: string) => {
        if (!isDownloadsPage(event) || typeof id !== 'string') throw new Error('请求来源无效');
        const account = activeAccount();
        const lib = downloadsFor(account);
        switch (action) {
            case 'pause': return lib.pause(id);
            case 'resume': return lib.resume(id);
            case 'external': return playDownload(lib, id);
            case 'play': {
                const file = lib.localFile(id);
                const task = lib.list().find(t => t.id === id)!;
                if (event.senderFrame?.url === pathToFileURL(downloadsPage).href)
                    return { file: pathToFileURL(file).href, title: task.title, position: task.details?.position || 0 };
                if (useConfiguredMpv()) {
                    const streams = await new ApiService(account.serverId, account.token).getStreamList(task.media.itemGuid);
                    const index = streams.data?.video_streams?.findIndex(v => v.media_guid === task.media.mediaGuid) ?? -1;
                    if (index < 0) throw new Error('当前片源不可用，可从更多菜单使用本地播放器');
                    if (!isDownloadsPage(event) || downloadsFor(activeAccount()) !== lib) return;
                    await playMedia({ id: task.media.itemGuid, sourceIndex: index });
                    return;
                }
                const url = new URL('/v/video/' + encodeURIComponent(task.media.itemGuid), account.serverId);
                url.searchParams.set('media_guid', task.media.mediaGuid);
                try { await getMainWindow().loadURL(url.href); }
                catch {
                    await openOfflineDownloads();
                    getMainWindow().webContents.send('downloads:offline-play', id);
                }
                return;
            }
            case 'show': return shell.showItemInFolder(lib.localFile(id));
            case 'remove': return lib.remove(id);
            default: throw new Error('未知的下载操作');
        }
    }, { useHandle: true });
}
