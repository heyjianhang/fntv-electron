import { ipcRenderer } from 'electron';
import type { DownloadState } from '../modules/downloads/types';

export const stateLabels: Record<DownloadState, string> = {
    completed: '已下载', downloading: '下载中', queued: '已排队', paused: '已暂停', failed: '下载失败',
};
interface Choice { id: string; number: number; name: string }
interface Seasons { scope: string; title: string; season?: string; episode?: string; seasons: Choice[] }
type States = Record<string, DownloadState | undefined>;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, label?: string) {
    const el = document.createElement(tag);
    el.className = cls;
    if (label) el.textContent = label;
    return el;
}

export async function selectEpisodes(target: string, notify: (msg: string) => void) {
    if (document.getElementById('fntv-episode-picker')) return;
    const dialog = element('dialog', 'fntv-picker');
    dialog.id = 'fntv-episode-picker';
    dialog.setAttribute('aria-labelledby', 'fntv-picker-title');
    const heading = element('header', 'picker-header'), headText = element('div', '');
    const h = element('h2', '', '选择下载剧集'); h.id = 'fntv-picker-title';
    const subtitle = element('p', 'picker-title');
    const close = element('button', 'picker-close', '×'); close.setAttribute('aria-label', '关闭选集');
    headText.append(h, subtitle); heading.append(headText, close);
    const toolbar = element('div', 'picker-tools');
    const season = element('select', 'picker-season'); season.setAttribute('aria-label', '选择季');
    const allLabel = element('label', 'picker-all'), all = element('input', ''); all.type = 'checkbox';
    allLabel.append(all, '全选本季'); toolbar.append(season, allLabel);
    const grid = element('div', 'picker-grid'); grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', '剧集');
    const status = element('div', 'picker-message', '正在读取剧集…'); status.setAttribute('role', 'status');
    const footer = element('footer', 'picker-footer'), count = element('span', ''), submit = element('button', 'picker-submit', '下载');
    footer.append(count, submit); dialog.append(heading, toolbar, grid, status, footer);
    const focus = document.activeElement;
    document.body.append(dialog); dialog.showModal();
    const selected = new Set<string>();
    let items: Choice[] = [], states: States = {}, ticket = 0, busy = false, firstEpisode: string | undefined;
    let scope = '';
    let timer: ReturnType<typeof setInterval> | undefined;
    const inputRows = new Map<string, { box: HTMLInputElement; detail: HTMLElement }>();
    function paint() {
        for (const item of items) {
            const row = inputRows.get(item.id);
            if (!row) continue;
            const state = states[item.id];
            if (state) selected.delete(item.id);
            row.box.disabled = busy || Boolean(state);
            row.box.checked = selected.has(item.id);
            row.detail.textContent = state ? stateLabels[state] : '';
            row.box.parentElement!.toggleAttribute('data-existing', Boolean(state));
        }
        const available = items.filter(e => !states[e.id]);
        const picked = available.filter(e => selected.has(e.id)).length;
        all.checked = Boolean(picked && picked === available.length);
        all.indeterminate = picked > 0 && picked < available.length;
        all.disabled = busy || !available.length;
        season.disabled = busy || !season.options.length;
        submit.disabled = busy || !selected.size;
        count.textContent = '已选 ' + selected.size + ' 集';
        close.disabled = busy;
    }
    async function refreshStates(version: number) {
        const ids = items.map(e => e.id);
        if (!ids.length) return;
        const next: States = await ipcRenderer.invoke('downloads:states', ids);
        if (version === ticket && dialog.open && !busy) { states = next; paint(); }
    }
    async function load() {
        const version = ++ticket;
        items = []; states = {}; inputRows.clear(); grid.replaceChildren(); paint();
        status.textContent = '正在读取剧集…';
        try {
            const episodes: Choice[] = await ipcRenderer.invoke('downloads:episodes', season.value);
            const next: States = await ipcRenderer.invoke('downloads:states', episodes.map(e => e.id));
            if (version !== ticket || !dialog.open) return;
            states = next; items = episodes.slice().sort((a,b) => a.number - b.number);
            if (firstEpisode && items.some(e => e.id === firstEpisode) && !states[firstEpisode]) selected.add(firstEpisode);
            firstEpisode = undefined;
            for (const ep of items) {
                const label = element('label','picker-episode'), box = element('input',''); box.type = 'checkbox';
                const name = element('span','picker-episode-name','第 ' + ep.number + ' 集');
                const detail = element('small','picker-state');
                if (ep.name) { const title = element('span','picker-episode-title',ep.name); title.title = ep.name; name.append(title); }
                box.addEventListener('change', () => { if (box.checked) selected.add(ep.id); else selected.delete(ep.id); paint(); });
                label.append(box, name, detail); grid.append(label); inputRows.set(ep.id, {box, detail});
            }
            status.textContent = items.length ? '' : '这一季暂无可下载的剧集';
        } catch { if (version === ticket) retry('该季加载失败', load); }
        paint();
    }
    function retry(message: string, action: () => Promise<void>) {
        status.textContent = message + '　';
        const b = element('button', 'picker-link', '重试'); b.onclick = () => { void action(); }; status.append(b);
    }
    async function start() {
        try {
            const result: Seasons = await ipcRenderer.invoke('downloads:seasons', target);
            if (!dialog.open) return;
            scope = result.scope;
            subtitle.textContent = result.title;
            for (const s of result.seasons.slice().sort((a,b) => a.number - b.number)) {
                const option = element('option', '', s.number === 0 ? '特别篇' : '第 ' + s.number + ' 季');
                option.value = s.id; season.append(option);
            }
            if (!season.options.length) { status.textContent = '暂无可下载的剧集'; return; }
            if (result.season && result.seasons.some(s => s.id === result.season)) season.value = result.season;
            firstEpisode = result.episode;
            await load();
        } catch { retry('剧集信息加载失败', start); }
    }
    season.onchange = () => { void load(); };
    all.onchange = () => { for (const ep of items.filter(e => !states[e.id])) { if (all.checked) selected.add(ep.id); else selected.delete(ep.id); } paint(); };
    close.onclick = () => dialog.close();
    dialog.oncancel = e => { if (busy) e.preventDefault(); };
    dialog.onclick = e => { if (e.target === dialog && !busy) { const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); } };
    dialog.onclose = () => { clearInterval(timer); dialog.remove(); if (focus instanceof HTMLElement && focus.isConnected) focus.focus({preventScroll:true}); };
    submit.onclick = async () => {
        if (busy || !selected.size) return;
        busy = true; paint();
        const ids = [...selected];
        let processed = 0, added = 0, failed = 0;
        for (const id of ids) {
            if (!dialog.isConnected) break;
            status.textContent = '正在加入下载 ' + (++processed) + ' / ' + ids.length;
            try {
                const r = await ipcRenderer.invoke('downloads:add', id, 0, scope);
                if (!r.existing) added++;
                states[id] = r.state; selected.delete(id);
            } catch { failed++; }
        }
        busy = false; paint();
        if (failed) status.textContent = '已加入 ' + added + ' 集，' + failed + ' 集未能加入，可重新下载所选剧集';
        else { dialog.close(); notify(added ? '已加入 ' + added + ' 集下载' : '所选剧集已在下载列表中'); }
    };
    paint(); await start();
    if (dialog.open) timer = setInterval(() => { if (!busy) void refreshStates(ticket).catch(() => {}); }, 2500);
}
