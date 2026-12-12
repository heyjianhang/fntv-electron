import { ipcRenderer } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHook, HookType } from '../core/hooks';
import { getSelectedSourceIndex, isSemanticPlayButton } from '../core/playback';
import { followRoom, roomError } from '../roomPlayback';
import { avatars } from '../../modules/watch_together/profile';
import { readPlayer } from '../../modules/watch_together/player';
import type { Listing, Member, Snapshot } from '../../modules/watch_together/protocol';

const icon = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 4.8a3.5 3.5 0 0 1 0 6.6M18 14a5 5 0 0 1 4 5v1"/></svg>';
const detailPath = /^\/v\/(?:movie|tv(?:\/episode|\/season)?|episode|other|detail|item)\/[\w-]+\/?$/;
const playerPath = /^\/v\/video\/[\w-]+\/?$/;

function element<T extends keyof HTMLElementTagNameMap>(tag: T, css = '', text = '') {
    const node = document.createElement(tag);
    node.className = css;
    if (text) node.textContent = text;
    return node;
}

// 在同一页面只取一次缩略图。播放心跳只带头像类型，不重复传输图片。
const photos = new Map<string, Promise<string>>();
function face(member: Member, code?: string) {
    const avatar = avatars.find(a => a.id === member.avatar);
    const node = element('span', 'face', avatar?.face || Array.from(member.nickname)[0] || '我');
    node.style.backgroundColor = avatar?.color || '#387970';
    node.title = member.nickname;
    if (member.avatar === 'photo' && code) {
        const key = code + '/' + member.id;
        let pending = photos.get(key);
        if (!pending) {
            if (photos.size >= 128) photos.delete(photos.keys().next().value || '');
            pending = ipcRenderer.invoke('room:photo',code,member.id) as Promise<string>;
            photos.set(key,pending);
        }
        void pending.then(src => {
            const img = new Image();
            img.alt = member.nickname;
            img.onload = () => node.replaceChildren(img);
            img.src = src;
        }).catch(() => photos.delete(key));
    }
    return node;
}

function faces(members: Member[], code: string) {
    const stack = element('span', 'stack');
    const visible = members.length > 3 ? 2 : members.length;
    stack.append(...members.slice(0, visible).map(member => face(member,code)));
    if (visible < members.length) stack.append(element('span', 'face more', '+' + (members.length - visible)));
    return stack;
}

function roomRow(room: Listing, enter: (code: string) => void) {
    const row = element('div', 'row');
    const info = element('div', 'info');
    const names = room.members.map(m => m.nickname).join('、');
    info.append(element('strong', '', names), element('div', 'muted', room.title));
    info.title = names + ' · ' + room.title;
    const button = element('button', 'primary', '加入');
    button.id = 'room-join-' + room.code;
    button.setAttribute('aria-label', '加入 ' + names + ' 的房间');
    button.onclick = () => enter(room.code);
    row.append(faces(room.members, room.code), info, button);
    return row;
}

function setup() {
    const style = new CSSStyleSheet();
    style.replaceSync(readFileSync(join(__dirname, '../../../resource/watch-together/rooms.css'), 'utf8'));
    const anchor = element('div');
    anchor.dataset.customPlay = 'true';
    const layer = element('div');
    const root = anchor.attachShadow({ mode: 'closed' });
    const overlay = layer.attachShadow({ mode: 'closed' });
    root.adoptedStyleSheets = overlay.adoptedStyleSheets = [style];
    const trigger = element('button');
    trigger.id = 'room-trigger';
    trigger.title = '一起看';
    trigger.setAttribute('aria-label', '一起看');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = icon;
    root.append(trigger);
    const panel = element('section');
    panel.id = 'room-lobby';
    panel.hidden = true;
    panel.setAttribute('aria-label', '一起看');
    const toast = element('div');
    toast.id = 'room-notice';
    toast.setAttribute('role', 'status');
    toast.hidden = true;
    overlay.append(panel, toast);

    let route = '';
    let session: Snapshot | undefined;
    let player: ReturnType<typeof followRoom> | undefined;
    let revision = 0;
    let busy = false;
    let timer: number | undefined;
    let refresh: number | undefined;
    let opening = 0;

    function notify(text: string, actor?: Member) {
        toast.replaceChildren();
        if (actor) toast.append(face(actor,session?.code), element('strong', '', actor.nickname));
        toast.append(element('span', '', text));
        toast.hidden = false;
        clearTimeout(timer);
        timer = window.setTimeout(() => { toast.hidden = true; }, 2300);
    }
    function close() {
        panel.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        clearTimeout(refresh);
        opening++;
    }
    function place() {
        if (panel.hidden) return;
        const box = trigger.getBoundingClientRect();
        const left = Math.max(12, Math.min(box.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12));
        panel.style.left = left + 'px';
        panel.style.top = Math.max(38, Math.min(box.bottom + 9, innerHeight - panel.offsetHeight - 12)) + 'px';
    }
    function showMembers(room: Snapshot) {
        const copy = element('button', 'primary', '复制邀请码');
        copy.id = 'room-copy';
        copy.onclick = async () => {
            try {
                await ipcRenderer.invoke('room:copy', room.id);
                copy.textContent = '已复制';
            } catch (error) { notify(roomError(error)); }
        };
        const title = element('div', 'line');
        title.append(element('h3', '', '一起看 · ' + room.members.length + ' 人'), copy);
        panel.replaceChildren(title, element('div', 'muted', room.private ? '仅凭邀请码加入' : '同一影视服务器的用户可加入'));
        for (const member of room.members) {
            const row = element('div', 'member');
            row.append(face(member, room.code), element('strong', '', member.nickname));
            if (member.id === room.id) row.append(element('span', 'muted', '我'));
            panel.append(row);
        }
        place();
    }
    function update(room?: Snapshot) {
        session = room;
        if (room) {
            trigger.replaceChildren(faces(room.members, room.code));
            trigger.setAttribute('aria-label', '一起看，' + room.members.length + ' 人');
            if (!panel.hidden) showMembers(room);
        } else {
            close();
            trigger.innerHTML = icon;
            trigger.setAttribute('aria-label', '一起看');
        }
    }
    async function connect() {
        const request = ++revision;
        try {
            const room: Snapshot | null = await ipcRenderer.invoke('room:current');
            if (room && request === revision) {
                player?.stop();
                player = followRoom(room, update, notify);
            }
        } catch (error) {
            if (request === revision) {
                notify(roomError(error));
                if (/暂时无法连接/.test(roomError(error))) window.setTimeout(() => {
                    if (request === revision) void connect();
                }, 1500);
            }
        }
    }
    function lobby() {
        const view = ++opening;
        const head = element('div', 'line');
        const settings = element('a', '', '设置');
        settings.href = '/v/settings/appearance#fntv-room-settings';
        head.append(element('h3', '', '一起看'), settings);
        const form = element('form', 'line');
        const input = element('input');
        input.id = 'room-code';
        input.placeholder = '输入邀请码';
        input.setAttribute('aria-label', '邀请码');
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.maxLength = 32;
        const submit = element('button', '', '加入');
        submit.id = 'room-submit';
        form.append(input, submit);
        const hidden = element('input');
        hidden.type = 'checkbox';
        hidden.id = 'room-private';
        const status = element('div', 'muted', '正在查找房间…');
        const list = element('div');
        const alert = element('div', 'error');
        alert.setAttribute('role','alert');
        panel.replaceChildren(head);
        async function enter(code?: string) {
            if (busy) return;
            busy = true;
            alert.textContent = '';
            panel.setAttribute('aria-busy', 'true');
            try {
                const video = playerPath.test(location.pathname) && document.querySelector('video');
                const data = code === undefined ? { hidden: hidden.checked, index: getSelectedSourceIndex(),
                    state: video && video.readyState ? readPlayer(video) : undefined } : { code };
                const path: string = await ipcRenderer.invoke('room:enter', data);
                close();
                if (path) location.assign(path);
                else await connect();
            } catch (error) {
                if (view === opening) alert.textContent = roomError(error);
                else notify(roomError(error));
            } finally {
                busy = false;
                panel.removeAttribute('aria-busy');
                place();
            }
        }
        form.onsubmit = e => { e.preventDefault(); void enter(input.value); };
        if (detailPath.test(route) || playerPath.test(route)) {
            const start = element('div', 'line');
            const label = element('label');
            label.append(hidden, '仅凭邀请码加入');
            const create = element('button', 'primary', '发起一起看');
            create.id = 'room-create';
            create.onclick = () => void enter();
            start.append(create, label);
            panel.append(start);
        }
        panel.append(form, alert, status, list);
        place();
        let last = '';
        async function load() {
            try {
                const rooms: Listing[] | null = await ipcRenderer.invoke('room:lobby');
                if (view !== opening) return;
                if (!rooms) {
                    panel.replaceChildren(head, element('div', 'muted', '请先在设置中填写一起看服务器地址。'));
                    return;
                }
                status.textContent = rooms.length ? '正在一起看' : '暂无公开房间，在影片详情或播放器中发起一起看。';
                const key = JSON.stringify(rooms);
                if (last !== key) list.replaceChildren(...rooms.map(r => roomRow(r, enter)));
                last = key;
            } catch (error) {
                if (view !== opening) return;
                status.textContent = roomError(error);
                list.replaceChildren();
                last = '';
            }
            place();
            refresh = window.setTimeout(load, 5000);
        }
        void load();
    }

    trigger.onclick = event => {
        event.stopPropagation();
        if (!panel.hidden) return close();
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        if (session) showMembers(session);
        else lobby();
    };
    window.addEventListener('pointerdown', e => {
        if (!panel.hidden && !e.composedPath().includes(layer) && !e.composedPath().includes(anchor)) close();
    }, true);
    window.addEventListener('keydown', e => {
        if (panel.hidden) return;
        if (e.key === 'Escape') { close(); trigger.focus(); }
        if (e.composedPath().includes(layer) || e.key === 'Escape') e.stopPropagation();
    }, true);
    window.addEventListener('resize', place);
    window.addEventListener('pagehide', () => { revision++; player?.stop(); close(); });

    function sync() {
        const path = location.pathname;
        const video = playerPath.test(path);
        if (route !== path) {
            revision++;
            player?.stop();
            player = undefined;
            update();
            toast.hidden = true;
            route = path;
            anchor.remove();
            if (video) void connect();
        }
        if (!/^\/v(?:\/|$)/.test(path) || /^\/v\/(?:settings|login)(?:\/|$)/.test(path)) {
            anchor.remove(); layer.remove(); return;
        }
        const fullscreen = document.fullscreenElement;
        const container = fullscreen && fullscreen.tagName !== 'VIDEO' ? fullscreen : document.body;
        if (layer.parentElement !== container) container.append(layer);
        if (video) {
            if (anchor.parentElement !== container) container.append(anchor);
            if (anchor.dataset.mode !== 'player') anchor.dataset.mode = 'player';
            player?.attach();
            return;
        }
        if (anchor.isConnected && (!detailPath.test(path) || anchor.dataset.mode === 'detail')) return;
        if (detailPath.test(path)) {
            const play = document.querySelector('button.semi-button-primary[class*="rounded-full"][class*="min-w-"]')
                || Array.from(document.querySelectorAll('button.semi-button-primary')).find(b => isSemanticPlayButton(b));
            if (play?.parentElement) {
                anchor.dataset.mode = 'detail';
                const download = play.parentElement.querySelector('#fntv-download-item');
                (download || play).after(anchor);
                return;
            }
        }
        if (anchor.isConnected) return;
        const tools = document.querySelector('.truncate.text-2xl')?.parentElement?.nextElementSibling;
        if (tools?.firstElementChild && tools.classList.contains('gap-base')) {
            anchor.dataset.mode = 'header';
            tools.firstElementChild.after(anchor);
        }
    }
    registerHook(HookType.OnDomChange, sync);
    window.addEventListener('popstate', sync);
    document.addEventListener('fullscreenchange', sync);
    sync();
}
registerHook(HookType.OnReady, () => {
    if (window.top === window && /^https?:$/.test(location.protocol)) setup();
});
