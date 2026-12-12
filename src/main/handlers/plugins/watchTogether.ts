import { app, clipboard, type IpcMainInvokeEvent } from 'electron';
import { getMainWindow } from '../../common/mainwin';
import { roomKey } from '../../common/roomConnection';
import { activeAccount } from '../../common/downloads';
import { registerHandler } from '../core/ipcHandler';
import { ApiService } from '../../../modules/fn_api/api';
import { RoomClient } from '../../../modules/watch_together/client';
import { readProfile, readRoomAddress, profileScope } from '../../../modules/watch_together/profileStore';
import { memberProfile } from '../../../modules/watch_together/profile';
import { validId, validState, type Action, type PlayerState, type MediaRef } from '../../../modules/watch_together/protocol';

interface Session extends MediaRef {
    client: RoomClient;
    id: string;
    code: string;
    scope: string;
    address: string;
}
type Enter = { code: string } | { hidden: boolean; index: number; state?: PlayerState };
let active: Session | undefined;
let opening = false;

function context(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    if (event.sender !== getMainWindow().webContents || !frame || frame !== event.sender.mainFrame)
        throw new Error('请在桌面端操作');
    const url = new URL(frame.url);
    const account = activeAccount();
    if (url.origin !== new URL(account.serverId).origin || !/^\/v(?:\/|$)/.test(url.pathname))
        throw new Error('请先登录当前影视服务器');
    const dir = app.getPath('userData');
    const address = readRoomAddress(dir, account.serverId);
    const scope = profileScope(account);
    if (active && (active.scope !== scope || active.address !== address)) leave();
    return { account, address, scope, url, dir };
}

function clientFor(ctx: ReturnType<typeof context>) {
    if (!ctx.address) throw new Error('请先在设置中填写一起看服务器地址');
    return new RoomClient(ctx.address, ctx.account.serverId, memberProfile(readProfile(ctx.dir, ctx.account)),
        roomKey(ctx.dir, ctx.account.serverId, ctx.address));
}

function matches(room: Session, url: URL): boolean {
    const media = url.searchParams.get('media_guid');
    return url.pathname.replace(/\/$/, '') === '/v/video/' + room.item && (!media || room.media === media);
}

function leave(): void {
    const previous = active;
    active = undefined;
    if (previous) void previous.client.leave().catch(() => { /* 服务端会自动清理掉线成员 */ });
}

function current(event: IpcMainInvokeEvent, id: string): Session {
    const { url } = context(event);
    if (!active || active.id !== id || !matches(active, url)) throw new Error('已离开房间');
    return active;
}

async function enter(event: IpcMainInvokeEvent, input: Enter) {
    const ctx = context(event);
    if (active || opening) throw new Error('已在房间中，返回后可切换房间');
    const client = clientFor(ctx);
    const api = new ApiService(ctx.account.serverId, ctx.account.token);
    const verify = () => {
        const latest = context(event);
        if (latest.scope !== ctx.scope || latest.address !== ctx.address || latest.url.href !== ctx.url.href)
            throw new Error('页面或账号已切换');
    };
    opening = true;
    try {
        // 仅用当前用户的 NAS 权限解析标识。绝不执行房间服务器提供的 URL 或路径。
        const invite = 'code' in input ? await client.inspect(input.code) : undefined;
        const id = invite?.item || /^\/v\/(?:movie|tv(?:\/episode|\/season)?|episode|other|detail|item|video)\/([\w-]+)\/?$/.exec(ctx.url.pathname)?.[1];
        if (!validId(id)) throw new Error('请在影片详情或播放页发起一起看');
        const { data: info, success } = await api.getPlayInfo(id);
        if (!success || !info?.item) throw new Error('本账号无权播放该影片或影片已移除');
        const item = info.item.play_item_guid || info.guid;
        if (!validId(item) || (invite && invite.item !== item)) throw new Error('当前账号找不到同一集影片');
        const streamList = await api.getStreamList(item);
        const streams = streamList.success && streamList.data?.video_streams || [];
        const selection = 'index' in input && Number.isSafeInteger(input.index) ? streams[input.index] : undefined;
        const inVideo = ctx.url.pathname.startsWith('/v/video/');
        const media = invite?.media || (inVideo && (ctx.url.searchParams.get('media_guid') || info.media_guid))
            || selection?.media_guid || info.media_guid;
        if (!validId(media) || !streams.some(s => s.media_guid === media)) throw new Error('当前账号无法播放房间所选片源');
        const title = info.type === 'Episode' && info.item.tv_title
            ? info.item.tv_title + ' · 第' + info.item.season_number + '季 第' + info.item.episode_number + '集'
            : info.item.title || '未命名影片';
        const saved = Number(info.ts ?? info.item.watched_ts) || 0;
        const state = 'state' in input && inVideo && input.state && validState(input.state) ? input.state :
            { paused: false, rate: 1, position: saved > 0 && saved < info.item.duration * 0.98 ? saved : 0 };
        verify();
        const snapshot = 'code' in input ? await client.join(input.code)
            : await client.create({ item, media, title, ...state }, input.hidden === true);
        verify();
        active = { item, media, client, scope: ctx.scope, address: ctx.address, id: snapshot.id, code: snapshot.code };
        // 保留飞牛内置播放器、下载原片拦截与各自的观看记录。
        return matches(active, ctx.url) ? '' : '/v/video/' + item + '?media_guid=' + media;
    } catch (error) {
        void client.leave().catch(() => {});
        throw error;
    } finally { opening = false; }
}

export function init(): void {
    const contents = getMainWindow().webContents;
    contents.on('did-start-navigation', (_event, target, _sameDocument, mainFrame) => {
        if (!mainFrame || !active) return;
        try {
            const url = new URL(target);
            if (url.origin === new URL(activeAccount().serverId).origin && matches(active, url)) return;
        } catch { /* 登出或窗口关闭 */ }
        leave();
    });
    contents.on('render-process-gone', leave);
    contents.on('destroyed', leave);
    app.on('before-quit', leave);
    const handle = { useHandle: true };
    registerHandler('room:lobby', async (event: IpcMainInvokeEvent) => {
        const ctx = context(event);
        if (!ctx.address) return null;
        const rooms = await clientFor(ctx).list();
        if (context(event).scope !== ctx.scope) throw new Error('账号已切换');
        return rooms;
    }, handle);
    registerHandler('room:photo', async (event: IpcMainInvokeEvent, code: string, member: string) => {
        const ctx = context(event);
        const photo = await clientFor(ctx).photo(code, member);
        if (context(event).scope !== ctx.scope) throw new Error('账号已切换');
        return photo;
    }, handle);
    registerHandler('room:enter', enter, handle);
    registerHandler('room:current', async (event: IpcMainInvokeEvent) => {
        const { url } = context(event);
        if (!active || !matches(active, url)) return null;
        const room = active;
        try {
            const snapshot = await room.client.watch(0);
            current(event, room.id);
            return snapshot;
        } catch (error) {
            if (active !== room) return null;
            if (error instanceof Error && !error.message.includes('暂时无法连接')) leave();
            throw error;
        }
    }, handle);
    registerHandler('room:watch', async (event: IpcMainInvokeEvent, id: string, since: number) => {
        if (!active || active.id !== id) return null;
        const room = current(event, id);
        // 导航退出会取消尚未返回的长轮询，不向已经销毁的页面报告连接失败。
        try {
            const result = await room.client.watch(since);
            current(event, id);
            return result;
        } catch (error) {
            if (active !== room) return null;
            throw error;
        }
    }, handle);
    registerHandler('room:control', async (event: IpcMainInvokeEvent, id: string, action: Action, state: PlayerState) => {
        const result = await current(event, id).client.control(action, state);
        current(event, id);
        return result;
    }, handle);
    registerHandler('room:copy', (event: IpcMainInvokeEvent, id: string) => {
        clipboard.writeText(current(event, id).code);
    }, handle);
    registerHandler('room:close', (event: IpcMainInvokeEvent, id: string) => {
        if (!active || active.id !== id) return;
        current(event, id);
        leave();
    }, handle);
}
