import { ipcRenderer } from 'electron';
import { registerHook, HookType } from '../core/hooks';
import { syncDownloadsNav } from '../downloadsPage';
import { selectEpisodes, stateLabels } from '../downloadPicker';
import { getSelectedSourceIndex, isSemanticPlayButton } from '../core/playback';
import type { DownloadState } from '../../modules/downloads/types';

const downloadIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v11m-4-4 4 4 4-4M4.5 16v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/></svg>';
interface Target { id: string; series: boolean }
function mediaTarget(url: URL): Target | undefined {
    const match = /^\/(?:v\/)?(tv(?:\/season|\/episode)?|movie|episode|other|detail|item)\/([\w-]+)\/?$/i.exec(url.pathname);
    if (match) return { id: match[2], series: /^(tv|episode)/i.test(match[1]) };
}
function notify(text: string) {
    document.getElementById('fntv-download-feedback')?.remove();
    const toast = document.createElement('div');
    toast.id = 'fntv-download-feedback'; toast.setAttribute('role', 'status'); toast.textContent = text;
    document.body.append(toast); setTimeout(() => toast.remove(), 3400);
}
const pending = new Set<string>();
async function download(target: Target, index: number) {
    if (pending.has(target.id)) return;
    pending.add(target.id);
    try {
        if (target.series) { await selectEpisodes(target.id, notify); return; }
        const result: { existing: boolean; state: DownloadState } = await ipcRenderer.invoke('downloads:add', target.id, index);
        notify(result.existing ? '影片' + stateLabels[result.state] + '，可在「下载」中查看' : '影片已加入下载');
    } catch (error) {
        notify(String(error instanceof Error ? error.message : error).split('Error: ').pop() || '未能加入下载');
    } finally { pending.delete(target.id); }
}
function detailBar(): HTMLElement | undefined {
    // 剧集的主播放按钮使用集号作为文案。
    const p = document.querySelector('button.semi-button-primary[class*="rounded-full"][class*="min-w-"]')
        || Array.from(document.querySelectorAll('button.semi-button-primary')).find(b => isSemanticPlayButton(b));
    return p?.parentElement || undefined;
}
function mountToolbar(bar: HTMLElement, trigger: HTMLElement | undefined, target: Target) {
    let b = document.getElementById('fntv-download-item') as HTMLButtonElement | null;
    if (b?.parentElement !== bar) { b?.remove(); b = null; }
    if (!b) {
        b = document.createElement('button'); b.type = 'button'; b.id = 'fntv-download-item'; b.dataset.customPlay = 'true';
        const peer = trigger?.firstElementChild || bar.querySelector('[title][class*="rounded-full"]');
        b.className = peer?.getAttribute('class') || 'fntv-download-circle';
        b.innerHTML = downloadIcon;
        b.onclick = e => { e.preventDefault(); e.stopPropagation(); const item = mediaTarget(new URL(location.href)); if (item) void download(item, getSelectedSourceIndex()); };
        bar.insertBefore(b, trigger || null);
    }
    const label = target.series ? '选择剧集下载' : '下载影片';
    if (b.title !== label) { b.title = label; b.setAttribute('aria-label', label); }
}
function cardTarget(trigger: Element) {
    // 海报、横版卡片和列表都带有指向当前条目的详情链接。
    let owner: Element | null = trigger;
    for (let i = 0; owner && i < 7; i++, owner = owner.parentElement) {
        const anchors = Array.from(owner.querySelectorAll<HTMLAnchorElement>('a[href]'));
        if (!anchors.length) continue;
        const targets = anchors.map(a => mediaTarget(new URL(a.href)));
        const target = targets[0];
        if (target && targets.every(t => t?.id === target.id && t.series === target.series)) return target;
        return;
    }
}
function mountMenu(toolbar: HTMLElement | undefined, detail: Target | undefined) {
    for (const trigger of Array.from(document.querySelectorAll<HTMLElement>('[aria-haspopup][aria-expanded=true][data-popupid]'))) {
        const pop = document.getElementById(trigger.dataset.popupid!);
        const menu = pop?.querySelector<HTMLElement>('ul[role=menu]');
        if (!menu || menu.querySelector('[data-fntv-download-action]')) continue;
        const onToolbar = trigger === toolbar;
        // 排除收藏、筛选和排序弹层。媒体菜单的触发器带圆形更多图标。
        if (!onToolbar && !trigger.querySelector('[class*="icon-box"]') &&
            !/管理版本|匹配影片|删除视频|继续播放|刷新元数据|从头开始播放/.test(menu.textContent || '')) continue;
        const target = onToolbar ? detail : cardTarget(trigger);
        if (!target) continue;
        const li = document.createElement('li');
        li.className = 'semi-dropdown-item'; li.setAttribute('role','menuitem'); li.tabIndex = 0;
        li.dataset.fntvDownloadAction = '';
        li.innerHTML = downloadIcon; li.append('下载');
        const act = (e: Event) => {
            e.stopPropagation(); e.preventDefault();
            // Semi 的受控菜单监听外部 mousedown 来收起浮层。
            document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            trigger.focus({ preventScroll: true });
            void download(target, onToolbar ? getSelectedSourceIndex() : 0);
        };
        li.onclick = act;
        li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') act(e); };
        menu.prepend(li);
    }
}
function mount(): void {
    syncDownloadsNav();
    if (!/^https?:$/.test(location.protocol) || location.hash === '#fntv-downloads') return;
    const target = mediaTarget(new URL(location.href));
    const bar = target ? detailBar() : undefined;
    const toolbar = bar?.querySelector<HTMLElement>(':scope > [aria-haspopup]') || undefined;
    if (bar && target) mountToolbar(bar, toolbar, target);
    else document.getElementById('fntv-download-item')?.remove();
    mountMenu(toolbar, target);
}
registerHook(HookType.OnReady, () => {
    mount();
    if (/^https?:$/.test(location.protocol)) {
        // Semi 有时先挂载浮层，再单独更新触发器的展开状态。
        new MutationObserver(mount).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'data-popupid'] });
    }
});
registerHook(HookType.OnDomChange, mount);
