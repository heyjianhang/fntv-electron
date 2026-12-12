import { createHash } from 'node:crypto';
import { roomRequest } from './transport';
import { normalizeRoomAddress } from './health';
import { isAvatarPhoto, type RoomProfile } from './profile';
import { inviteCode, validId, validState, type Action, type Listing, type MediaRef, type Member,
    type PlayerState, type RoomMovie, type Snapshot } from './protocol';

function members(value: Member[]): boolean {
    return Array.isArray(value) && value.length > 0 && value.length <= 32 &&
        value.every(m => m && validId(m.id) && typeof m.nickname === 'string' && m.nickname.length <= 128 && typeof m.avatar === 'string');
}

// 每次入房使用单独的客户端。影视 token、访问码与本地播放地址不参与房间协议。
export class RoomClient {
    private readonly library: string;
    private readonly root: string;
    private id = '';
    private key = '';
    private code = '';
    private seq = 0;
    private readonly cancel = new AbortController();

    constructor(address: string, server: string, private readonly profile: RoomProfile, private readonly serviceKey = '') {
        this.root = normalizeRoomAddress(address) + '/v1/rooms/';
        this.library = createHash('sha256').update(server.replace(/\/+$/, '')).digest('hex');
    }

    private async post<T>(op: string, data: object): Promise<T> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-FNTV-Library': this.library };
        if (this.key) headers.Authorization = 'Bearer ' + this.key;
        const timeout = AbortSignal.timeout(op === 'watch' ? 9000 : 5000);
        const signal = op === 'watch' ? AbortSignal.any([timeout, this.cancel.signal]) : timeout;
        const response = await roomRequest(this.root + op, this.serviceKey, signal, headers, JSON.stringify(data)).catch(() => { throw new Error('一起看服务暂时无法连接'); });
        if (response.status === 403) throw new Error('一起看连接密钥无效，请在设置中更新');
        if (response.status === 400 && (op === 'join' || op === 'create') && isAvatarPhoto(this.profile.avatar))
            throw new Error('头像上传失败，请确认一起看服务已升级到 room.7');
        if (response.status === 401) throw new Error('房间连接已过期');
        if (response.status === 404) throw new Error(op === 'list' || op === 'create' ? '请升级一起看服务以支持房间' : '房间不存在或已结束');
        if (response.status === 409) throw new Error('房间已满，请稍后再试');
        if (!response.ok) throw new Error('房间请求失败，请检查服务状态');
        return response.json() as Promise<T>;
    }

    async list(): Promise<Listing[]> {
        const { rooms } = await this.post<{rooms: Listing[]}>('list', {});
        if (!Array.isArray(rooms) || rooms.length > 128 || !rooms.every(r => r && typeof r.title === 'string'
            && r.title.length <= 400 && members(r.members) && inviteCode(r.code) === r.code)) throw new Error('房间列表格式异常');
        return rooms;
    }

    async photo(code: string, member: string): Promise<string> {
        if (!validId(member)) throw new Error('成员标识无效');
        const result = await this.post<{image: string}>('avatar', {code:inviteCode(code), member});
        if (!isAvatarPhoto(result.image)) throw new Error('房间头像格式无效');
        return result.image;
    }

    async inspect(code: string): Promise<MediaRef> {
        const { item, media } = await this.post<MediaRef>('inspect', { code: inviteCode(code) });
        if (!validId(item) || !validId(media)) throw new Error('无效的房间影片');
        return { item, media };
    }

    private snapshot(value: Snapshot): Snapshot {
        if (!validState(value) || value.code !== this.code || !members(value.members) || !Number.isSafeInteger(value.version)
            || !Array.isArray(value.events) || value.events.length > 32 || value.events.some(e => !e || !members([e.actor])
                || !Number.isFinite(e.position) || !Number.isSafeInteger(e.version))) throw new Error('无效的房间状态');
        const { code, version, members: list, position, paused, rate, events } = value;
        return { code, version, members: list, position, paused, rate, events, private: value.private, id: this.id };
    }

    private async enter(op: 'join' | 'create', body: object): Promise<Snapshot> {
        const data = await this.post<Snapshot & { token: string }>(op,
            { ...body, nickname: this.profile.nickname, avatar: this.profile.avatar });
        if (!/^[0-9a-f]{64}$/.test(data.token) || !validId(data.id)) throw new Error('入房凭证无效');
        this.code = inviteCode(data.code);
        this.id = data.id;
        this.key = data.token;
        return this.snapshot(data);
    }

    create(movie: RoomMovie, hidden: boolean): Promise<Snapshot> {
        const { item, media, title, paused, rate, position } = movie;
        return this.enter('create', { movie: { item, media, title, paused, rate, position }, private: hidden });
    }
    join(code: string): Promise<Snapshot> {
        return this.enter('join', { code: inviteCode(code) });
    }
    async watch(since: number): Promise<Snapshot> {
        return this.snapshot(await this.post<Snapshot>('watch', { code: this.code, since }));
    }
    async control(action: Action, state: PlayerState): Promise<Snapshot> {
        if (!['play','pause','rate','seek','ended'].includes(action) || !validState(state)) throw new Error('播放操作无效');
        const { position, paused, rate } = state;
        return this.snapshot(await this.post<Snapshot>('control', {
            code: this.code, seq: ++this.seq, action, state: { position, paused, rate },
        }));
    }
    async leave(): Promise<void> {
        this.cancel.abort();
        if (this.key) {
            const request = this.post('leave', { code: this.code });
            this.key = '';
            await request;
        }
    }
}
