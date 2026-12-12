import { ipcRenderer } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHook, HookType } from '../core/hooks';
import { followRoom, roomError } from '../roomPlayback';
import { avatars } from '../../modules/watch_together/profile';
import { readPlayer } from '../../modules/watch_together/player';
import type { Listing, Member, Snapshot } from '../../modules/watch_together/protocol';

const icon = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 4.8a3.5 3.5 0 0 1 0 6.6M18 14a5 5 0 0 1 4 5v1"/></svg>';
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

    let page = '';
    let revision = 0;
    let session: Snapshot | undefined;
    let player: ReturnType<typeof followRoom> | undefined;
    let publishing = false;
    let joining = false;
    let loaded = false;
    let starting = false;
    let shareError = '';
    let retry: number | undefined;
    let timer: number | undefined;
    let refresh: number | undefined;
    let expiry: number | undefined;
    let frame: number | undefined;
    let sharing = { enabled: false, configured: false };
    let rooms: Listing[] = [];
    let lastList = '';
    let listError = '';
    let loading = false;
    const inPlayer = () => playerPath.test(location.pathname);
    const badge = element('span', 'badge');
    badge.hidden = true;
    trigger.append(badge);
    const list = element('div','list');
    const alert = element('div','error');
    alert.setAttribute('role','alert');
    const toggle = element('button','switch-row');
    toggle.id = 'room-sharing';
    toggle.type = 'button';
    toggle.setAttribute('role','switch');
    toggle.append(element('span','','共享我的观看状态'), element('span','switch'));
    const settings = element('a', '', '设置');
    settings.href = '/v/settings/appearance#fntv-room-settings';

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
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
    }

    function place() {
        if (panel.hidden) return;
        const box = trigger.getBoundingClientRect();
        if (!anchor.isConnected || !box.width || box.bottom <= 0 ||
            !trigger.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
            (inPlayer() && anchor.closest('.xgplayer-inactive'))) {
            close();
            return;
        }
        const width = panel.offsetWidth;
        const tip = box.left + box.width / 2;
        const left = Math.max(12, Math.min(tip - width * .66, innerWidth - width - 12));
        panel.style.left = left + 'px';
        panel.style.top = Math.max(8,box.bottom + 12) + 'px';
        panel.style.maxHeight = Math.max(50, innerHeight - box.bottom - 24) + 'px';
        panel.style.setProperty('--tip', Math.min(width-22,Math.max(22,tip-left)) + 'px');
    }
    // 菜单独立挂载避免被标题栏裁剪，标题隐藏时一同收起。
    function trackHeader() {
        place();
        if (!panel.hidden && inPlayer()) frame = requestAnimationFrame(trackHeader);
    }

    function drawSwitch() {
        toggle.setAttribute('aria-checked', String(sharing.enabled));
        toggle.disabled = !loaded || !sharing.configured;
    }

    function renderPanel() {
        if (panel.hidden) return;
        drawSwitch();
        panel.classList.toggle('player', inPlayer());
        if (inPlayer()) {
            panel.replaceChildren();
            if (session) {
                const members = element('div','list');
                for (const member of session.members) {
                    const row = element('div', 'member');
                    row.append(face(member,session.code), element('strong','',member.nickname));
                    if (member.id === session.id) row.append(element('span','muted','我'));
                    members.append(row);
                }
                panel.append(members);
            }
            if (!session || publishing) panel.append(sharing.configured ? toggle : settings);
            panel.append(alert);
        } else {
            const head = element('div','line');
            head.append(element('h3','','一起看'));
            if (!sharing.configured || listError) head.append(settings);
            panel.replaceChildren(head, list, alert, toggle);
            renderList();
        }
        place();
    }

    function renderList() {
        const key = JSON.stringify([rooms,listError,sharing.configured,loaded]);
        if (key === lastList) return;
        lastList = key;
        if (rooms.length) list.replaceChildren(...rooms.map(room => roomRow(room, joinRoom)));
        else list.replaceChildren(element('div','empty',listError || (!loaded ? '正在连接…' :
            !sharing.configured ? '请先设置一起看服务器' : '暂时没有人在共享观看')));
    }

    function update(room?: Snapshot) {
        session = room;
        if (room) {
            trigger.replaceChildren(faces(room.members, room.code));
            trigger.setAttribute('aria-label', '一起看，' + room.members.length + ' 人');
            if (!panel.hidden) renderPanel();
        } else {
            close();
            trigger.innerHTML = icon;
            trigger.append(badge);
            trigger.setAttribute('aria-label', '一起看');
        }
    }

    async function joinRoom(code: string) {
        if (joining) return;
        const id = revision;
        joining = true;
        alert.textContent = '';
        panel.setAttribute('aria-busy','true');
        try {
            const path: string = await ipcRenderer.invoke('room:enter',code);
            if (id !== revision) return;
            close();
            if (path) location.assign(path);
        } catch (error) {
            if (id === revision) alert.textContent = roomError(error);
        } finally {
            joining = false;
            panel.removeAttribute('aria-busy');
        }
    }

    // 收起时只刷新角标，展开列表后再加载头像。
    async function refreshList() {
        if (!loaded || !sharing.configured || inPlayer() || loading || !anchor.isConnected || (panel.hidden && document.hidden)) return;
        const id = revision;
        loading = true;
        clearTimeout(refresh);
        const hadError = !!listError;
        try {
            const next: Listing[] | null = await ipcRenderer.invoke('room:lobby');
            if (id !== revision) return;
            rooms = next || [];
            listError = '';
            if (next === null) sharing.configured = false;
        } catch (error) {
            if (id !== revision) return;
            rooms = [];
            listError = roomError(error);
        } finally {
            if (id === revision) {
                loading = false;
                badge.hidden = !rooms.length;
                badge.textContent = rooms.length > 99 ? '99+' : String(rooms.length);
                if (!panel.hidden) {
                    if (hadError !== !!listError || !sharing.configured) renderPanel();
                    else renderList();
                }
                refresh = window.setTimeout(refreshList,panel.hidden ? 20000 : 5000);
            }
        }
    }

    function retryPublish(paused: boolean) {
        clearTimeout(retry);
        retry = window.setTimeout(() => { retry = undefined; void publish(paused); },15000);
    }

    function attach(room: Snapshot, owner: boolean) {
        player?.stop();
        publishing = owner;
        player = followRoom(room, next => {
            update(next);
            if (!next && owner && sharing.enabled) retryPublish(false);
        }, notify, owner);
    }

    async function publish(allowPaused = false) {
        if (!loaded || !inPlayer() || !sharing.enabled || starting || session || retry !== undefined) return;
        const video = document.querySelector('video');
        if (!video || !video.readyState || video.ended || (video.paused && !allowPaused && !video.played.length)) return;
        const id = revision;
        starting = true;
        try {
            const room: Snapshot = await ipcRenderer.invoke('room:publish',readPlayer(video));
            if (id === revision && sharing.enabled) {
                shareError = '';
                attach(room,true);
            }
        } catch (error) {
            if (id !== revision || !sharing.enabled) return;
            const message = roomError(error);
            if (shareError !== message) notify(message);
            shareError = message;
            retryPublish(allowPaused);
        } finally {
            if (id === revision) starting = false;
        }
    }

    async function initialize() {
        const id = revision;
        try {
            const status = await ipcRenderer.invoke('room:sharing');
            const room = inPlayer() && await ipcRenderer.invoke('room:current');
            if (id !== revision) return;
            sharing = status;
            listError = '';
            loaded = true;
            if (room) attach(room,room.publishing);
            else if (inPlayer()) void publish();
            else void refreshList();
            renderPanel();
        } catch (error) {
            if (id !== revision) return;
            listError = roomError(error);
            renderPanel();
            if (inPlayer()) notify(listError);
            retry = window.setTimeout(() => { retry = undefined; void initialize(); },5000);
        }
    }

    toggle.onclick = async () => {
        const id = revision;
        toggle.disabled = true;
        alert.textContent = '';
        try {
            const status = await ipcRenderer.invoke('room:sharing',!sharing.enabled);
            if (id !== revision) return;
            sharing = status;
            if (!sharing.enabled) {
                clearTimeout(retry);
                retry = undefined;
                if (publishing) {
                    player?.stop();
                    player = undefined;
                    publishing = false;
                    update();
                }
            } else if (inPlayer()) void publish(true);
        } catch (error) {
            if (id === revision) alert.textContent = roomError(error);
        } finally { drawSwitch(); }
    };

    trigger.onclick = event => {
        event.stopPropagation();
        if (!panel.hidden) return close();
        panel.hidden = false;
        alert.textContent = '';
        trigger.setAttribute('aria-expanded', 'true');
        renderPanel();
        if (inPlayer()) trackHeader();
        else void refreshList();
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
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshList(); });

    function reset() {
        revision++;
        clearTimeout(refresh);
        clearTimeout(retry);
        clearTimeout(expiry);
        retry = undefined;
        loaded = starting = loading = publishing = false;
        player?.stop();
        player = undefined;
        sharing = {enabled:false,configured:false};
        rooms = [];
        badge.hidden = true;
        lastList = listError = shareError = '';
        update();
        toast.hidden = true;
        anchor.remove();
    }
    window.addEventListener('pagehide', () => { reset(); page = ''; });
    window.addEventListener('pageshow', sync);
    document.addEventListener('playing', e => {
        if (e.target instanceof HTMLVideoElement && inPlayer()) {
            clearTimeout(expiry);
            sync();
            void publish();
        }
    },true);
    document.addEventListener('ended', e => {
        if (!(e.target instanceof HTMLVideoElement) || !publishing || !session) return;
        const id = session.id;
        expiry = window.setTimeout(() => {
            if (session?.id !== id || !document.querySelector('video')?.ended) return;
            player?.stop();
            player = undefined;
            update();
            void ipcRenderer.invoke('room:close',id).catch(() => {});
        },800);
    },true);

    function sync() {
        const path = location.pathname;
        const video = inPlayer();
        const key = video ? path + '?' + new URLSearchParams(location.search).get('media_guid') : path;
        const permitted = /^\/v(?:\/|$)/.test(path) && !/^\/v\/(?:settings|login)(?:\/|$)/.test(path);
        if (page !== key) {
            reset();
            page = key;
            if (permitted && video) void initialize();
        }
        if (!permitted) { layer.remove(); return; }
        const fullscreen = document.fullscreenElement;
        const container = fullscreen && fullscreen.tagName !== 'VIDEO' ? fullscreen : document.body;
        if (layer.parentElement !== container) container.append(layer);
        if (video) {
            // 与原生播放详情按钮共用 PlayerHeaderLayout 的 flex 行和显隐动画。
            const info = container.querySelector('.mt-2.flex.size-full.items-center.justify-between > .ml-2.flex.size-7.shrink-0.items-center');
            if (info && anchor.nextElementSibling !== info) {
                anchor.dataset.mode = 'player';
                info.before(anchor);
            } else if (!info && anchor.isConnected) {
                anchor.remove();
                close();
            }
            player?.attach();
            return;
        }
        if (anchor.isConnected) return;
        const tools = document.querySelector('.truncate.text-2xl')?.parentElement?.nextElementSibling;
        if (tools?.firstElementChild && tools.classList.contains('gap-base')) {
            anchor.dataset.mode = 'header';
            tools.firstElementChild.after(anchor);
            if (!loaded) void initialize();
            else void refreshList();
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
