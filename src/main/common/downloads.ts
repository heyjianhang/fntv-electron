import { app, shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getMainWindow } from './mainwin';
import { pathToFileURL } from 'node:url';
import { readConfig } from '../../modules/fn_config/config';
import { DownloadLibrary } from '../../modules/downloads/library';
import { openNasMedia, resolveSource, verifyNasRevision, type DownloadAccount } from '../../modules/downloads/nas';

export function activeAccount(): DownloadAccount {
    const config = readConfig();
    if (!config?.account || !config.domain || !config.token) throw new Error('请先登录影视账户');
    return { serverId: config.domain.replace(/\/+$/, ''), accountId: config.account, token: config.token };
}

let current: { key: string; library: DownloadLibrary } | undefined;

export function defaultDownloadDirectory(account: DownloadAccount): string {
    const key = JSON.stringify([account.serverId, account.accountId]);
    return path.join(app.getPath('userData'), 'downloads', createHash('sha256').update(key).digest('hex'));
}

export function downloadsFor(account: DownloadAccount): DownloadLibrary {
    const key = JSON.stringify([account.serverId, account.accountId]);
    if (current?.key === key) return current.library;
    current?.library.pauseAll();
    // 同一账户再次登录时，未结束的写入仍归原下载队列所有。
    const previous = libraries.get(key);
    if (previous) {
        current = { key, library: previous };
        return previous;
    }
    const directory = defaultDownloadDirectory(account);
    function currentAccount(): DownloadAccount {
        const active = activeAccount();
        if (active.serverId !== account.serverId || active.accountId !== account.accountId)
            throw new Error('请切回创建任务的影视账户');
        return active;
    }
    const library = new DownloadLibrary(directory,
        (task, headers, signal) => openNasMedia(currentAccount(), task.media.mediaGuid, headers, signal),
        task => verifyNasRevision(currentAccount(), task));
    libraries.set(key, library);
    current = { key, library };
    return library;
}

export function pauseDownloads(): void {
    current?.library.pauseAll();
}

export async function matchingDownload(account: DownloadAccount, itemGuid: string, index: number) {
    const library = downloadsFor(account);
    if (!library.list().some(t => t.state === 'completed' && t.media.itemGuid === itemGuid)) return undefined;
    const source = await resolveSource(account, itemGuid, index);
    const task = library.find(source);
    if (!task || task.state !== 'completed') return undefined;
    return { id: task.id, file: library.localFile(task.id) };
}

const libraries = new Map<string, DownloadLibrary>();
export const downloadsPage = path.join(__dirname, '../../../resource/downloads/index.html');

export function isDownloadsPage(event: Electron.IpcMainInvokeEvent): boolean {
    const contents = getMainWindow().webContents;
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return false;
    const url = new URL(event.senderFrame.url);
    return url.href === pathToFileURL(downloadsPage).href ||
        (url.origin === new URL(activeAccount().serverId).origin && url.hash === '#fntv-downloads');
}

export async function openOfflineDownloads(): Promise<void> {
    await getMainWindow().loadFile(downloadsPage);
}

export async function showDownloads(): Promise<void> {
    const win = getMainWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const url = win.webContents.getURL();
    if (!win.webContents.isCrashed() && /^https?:/.test(url) && new URL(url).origin === new URL(activeAccount().serverId).origin) {
        // 失败的远程加载也可能保留原 URL，此时改在主窗口展示离线列表。
        const hasShell = await win.webContents.executeJavaScript('Boolean(document.querySelector("#fntv-download-nav, .trim-ui__scrollbar--list-specific"))').catch(() => false);
        if (hasShell) win.webContents.send('downloads:navigate');
        else await openOfflineDownloads();
    } else if (url !== pathToFileURL(downloadsPage).href) {
        await win.loadFile(downloadsPage);
    }
}

export async function playDownload(library: DownloadLibrary, id: string): Promise<void> {
    const file = library.localFile(id);
    if (process.platform === 'darwin' && existsSync('/Applications/IINA.app')) {
        await promisify(execFile)('/usr/bin/open', ['-a', '/Applications/IINA.app', file]);
        return;
    }
    const error = await shell.openPath(file);
    if (error) throw new Error('请先为此视频格式设置本地播放器');
}
