import { ipcRenderer } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { mountDownloadSettings, openDownloadSettings } from './downloadSettings';

const assets = join(__dirname, '../../resource/downloads');
const offlinePage = pathToFileURL(join(assets, 'index.html')).href;
const marker = '#fntv-downloads';
let panel: HTMLElement | undefined;
let dispose: (() => void) | undefined;
let sheet: CSSStyleSheet | undefined;
const knownIcons = new Map<string, Element>();
const icon = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path data-outline="" d="M7 3.5h10a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3Z M12 7v8m-3.4-3.4L12 15l3.4-3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
    <path data-solid="" fill="currentColor" fill-rule="evenodd" d="M7 2.5h10a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4v-11a4 4 0 0 1 4-4Zm4 5a1 1 0 0 1 2 0v5.2l2-2a1 1 0 1 1 1.4 1.4l-3.7 3.7a1 1 0 0 1-1.4 0l-3.7-3.7a1 1 0 0 1 1.4-1.4l2 2Z"/></svg>`;

function styleShell() {
    if (sheet) return;
    sheet = new CSSStyleSheet();
    sheet.replaceSync(readFileSync(join(assets, 'navigation.css'), 'utf8'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

function closePanel() {
    dispose?.(); dispose = undefined;
    panel?.parentElement?.removeAttribute('data-fntv-content');
    document.querySelector('[data-fntv-header]')?.removeAttribute('data-fntv-header');
    panel?.remove(); panel = undefined;
    document.documentElement.removeAttribute('data-fntv-downloads');
    document.querySelectorAll('[data-fntv-caption], [data-fntv-active]').forEach(el => {
        el.removeAttribute('data-fntv-caption'); el.removeAttribute('data-fntv-active');
    });
    document.getElementById('fntv-download-caption')?.remove();
    document.querySelectorAll('.fntv-inactive-glyph').forEach(el => el.remove());
}

function renderIn(parent: HTMLElement) {
    if (panel?.parentElement === parent) return;
    closePanel();
    panel = document.createElement('section');
    panel.id = 'fntv-downloads-panel';
    panel.setAttribute('aria-label', '下载');
    parent.dataset.fntvContent = '';
    parent.append(panel);
    const root = panel.attachShadow({ mode: 'closed' });
    const css = new CSSStyleSheet();
    css.replaceSync(readFileSync(join(assets, 'downloads.css'), 'utf8'));
    root.adoptedStyleSheets = [css];
    const widget = require(join(assets, 'downloads.js'));
    const playOffline = async (id: string) => {
        const media = await ipcRenderer.invoke('downloads:action', id, 'play');
        if (location.href !== offlinePage || !media?.file) return;
        root.querySelector('.offline-player')?.remove();
        const surface = document.createElement('section');
        surface.className = 'offline-player';
        const back = document.createElement('button'); back.type = 'button'; back.textContent = '‹ 返回下载';
        const title = document.createElement('strong'); title.textContent = media.title;
        const video = document.createElement('video');
        video.controls = true; video.autoplay = true; video.src = media.file;
        const record = () => {
            if (Number.isFinite(video.duration))
                void ipcRenderer.invoke('downloads:position', id, video.currentTime, video.duration).catch(() => {});
        };
        let last = 0;
        video.ontimeupdate = () => { if (Date.now() - last > 4000) { last = Date.now(); record(); } };
        video.onloadedmetadata = () => { if (media.position > 0 && media.position < video.duration - 1) video.currentTime = media.position; };
        video.onpause = record; video.onended = record;
        back.onclick = () => { video.pause(); record(); surface.remove(); };
        const error = document.createElement('p'); error.hidden = true;
        video.onerror = () => { error.textContent = '此视频编码需要从更多菜单使用本地播放器打开'; error.hidden = false; };
        surface.append(back, title, video, error); root.append(surface);
    };
    const onOfflinePlay = (_event: unknown, id: string) => { void playOffline(id); };
    if (location.href === offlinePage) ipcRenderer.on('downloads:offline-play', onOfflinePlay);
    const unmount = widget.mount(root, {
        settings: openDownloadSettings,
        list: () => ipcRenderer.invoke('downloads:list'),
        details: (id: string) => ipcRenderer.invoke('downloads:details', id),
        action: (id: string, action: string) => action === 'play' && location.href === offlinePage
            ? playOffline(id) : ipcRenderer.invoke('downloads:action', id, action),
    });
    dispose = () => { unmount(); ipcRenderer.removeListener('downloads:offline-play', onOfflinePlay); };
}

export function openDownloadSection() {
    if (location.href === offlinePage || location.hash === marker) return;
    if (!document.querySelector('.trim-ui__scrollbar--list-specific, main')) {
        location.assign(new URL('/v/' + marker, location.href).href);
        return;
    }
    location.hash = marker;
}

export function syncDownloadsNav(): void {
    const offline = location.href === offlinePage;
    if (offline) {
        styleShell();
        const back = document.getElementById('fntv-return');
        if (back) back.onclick = () => { if (history.length > 1) history.back(); else ipcRenderer.invoke('downloads:return'); };
        renderIn(document.querySelector('main')!); return;
    }
    if (!/^https?:$/.test(location.protocol)) return;
    styleShell();
    mountDownloadSettings();
    const active = location.hash === marker;
    const favorite = document.querySelector<HTMLAnchorElement>('a[href$="/favorite"],a[href$="/favorite/"]');
    let nav = document.getElementById('fntv-download-nav');
    if (favorite && !nav) {
        const a = document.createElement('a');
        a.id = 'fntv-download-nav'; a.href = marker;
        a.innerHTML = icon + '<span>下载</span>';
        a.addEventListener('click', event => {
            event.preventDefault(); openDownloadSection();
            const drawer = a.closest<HTMLElement>('.fixed.inset-0');
            drawer?.querySelector<HTMLElement>(':scope > .absolute.inset-0')?.click();
        });
        favorite.after(a); nav = a;
    }
    if (!active) {
        if (panel) closePanel();
        nav?.removeAttribute('aria-current');
        favorite?.parentElement?.querySelectorAll<HTMLAnchorElement>('a[href]:not([aria-current]):not(.trim-mc__sidebar--active-item)').forEach(a => {
            const glyph = a.querySelector('svg');
            if (glyph && !knownIcons.has(a.pathname)) knownIcons.set(a.pathname, glyph.cloneNode(true) as Element);
        });
        return;
    }
    const scroller = document.querySelector<HTMLElement>('.trim-ui__scrollbar--list-specific');
    const parent = scroller?.parentElement || document.querySelector<HTMLElement>('main');
    if (!parent) return;
    renderIn(parent);
    document.documentElement.dataset.fntvDownloads = '';
    nav?.setAttribute('aria-current', 'page');
    const header = scroller?.parentElement?.previousElementSibling;
    header?.setAttribute('data-fntv-header', '');
    const caption = header?.querySelector<HTMLElement>('.truncate.text-2xl:not(#fntv-download-caption)');
    if (caption && !document.getElementById('fntv-download-caption')) {
        caption.setAttribute('data-fntv-caption', '');
        const label = document.createElement('div');
        label.className = caption.className; label.id = 'fntv-download-caption'; label.textContent = '下载';
        caption.after(label);
    }
    document.querySelectorAll<HTMLAnchorElement>('a.trim-mc__sidebar--active-item').forEach(a => {
        if (a.hasAttribute('data-fntv-active')) return;
        a.dataset.fntvActive = '';
        const holder = a.firstElementChild, original = knownIcons.get(a.pathname);
        if (!holder) return;
        const copy = document.createElement('span');
        copy.className = 'fntv-inactive-glyph';
        if (/\/favorite\/?$/.test(a.pathname)) copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 20S2.3 14 2.3 7.9c0-5.2 6.3-6.5 9.7-2 3.4-4.5 9.7-3.2 9.7 2C21.7 14 12 20 12 20Z"/></svg>';
        else if (/\/v\/?$/.test(a.pathname)) copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="m3 10 9-7 9 7v10.5H3Z"/></svg>';
        else if (original) copy.append(original.cloneNode(true));
        else return;
        a.append(copy);
    });
}
ipcRenderer.on('downloads:navigate', openDownloadSection);
window.addEventListener('hashchange', syncDownloadsNav);
window.addEventListener('popstate', syncDownloadsNav);

window.addEventListener('online', () => {
    if (location.href === offlinePage || location.hash === marker) void ipcRenderer.invoke('downloads:sync').catch(() => {});
});
