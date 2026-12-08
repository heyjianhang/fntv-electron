import { ipcRenderer } from 'electron';

interface Location { path: string; custom: boolean }

export function openDownloadSettings(): void {
    if (document.querySelector('#fntv-storage-settings')) return;
    const host = document.createElement('div');
    host.id = 'fntv-storage-settings';
    const root = host.attachShadow({ mode: 'closed' });
    const css = new CSSStyleSheet();
    css.replaceSync(`
        * { box-sizing:border-box; }
        dialog { width:min(430px,92vw);padding:22px;margin:auto;border:1px solid var(--semi-color-border,#444);
            border-radius:12px;background:var(--semi-color-bg-2,#262628);color:var(--semi-color-text-0,#eee);
            font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 12px 50px #0004; }
        dialog::backdrop { background:#0007; } h2 { margin:0;font-size:19px; } h3 { margin:18px 0 6px;font-size:14px; }
        header,footer { display:flex;align-items:center;justify-content:space-between;gap:8px; }
        output { display:block;padding:9px 11px;border-radius:6px;overflow-wrap:anywhere;
            background:var(--semi-color-fill-1,#303033);user-select:text;font-size:13px; }
        p { margin:8px 0 18px;font-size:12px;color:var(--semi-color-text-2,#aaa); }
        button { cursor:pointer;border:0;background:transparent;color:inherit;font:inherit; }
        button:focus-visible { outline:2px solid var(--semi-color-primary,#1677ff);outline-offset:2px; }
        button:disabled { opacity:.55;cursor:default; }
        .change { background:var(--semi-color-primary,#1677ff);color:white;border-radius:6px;padding:7px 15px;margin-left:auto; }
        .close { font-size:22px;line-height:1;width:28px;height:28px;border-radius:50%;background:var(--semi-color-fill-0,#333); }
        .reset { color:var(--semi-color-text-1,#ccc);padding:4px 0; }
        [role=alert] { color:var(--semi-color-danger,#ed777a); } [hidden], [role=alert]:empty { display:none; }
    `);
    root.adoptedStyleSheets = [css];
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby','storage-heading');
    dialog.innerHTML = '<header><h2 id="storage-heading">下载设置</h2><button class="close" aria-label="关闭下载设置">×</button></header>' +
        '<h3>下载存放位置</h3><output aria-label="当前文件夹">正在读取…</output>' +
        '<p>更改后，新任务保存到所选文件夹。已有任务继续使用原位置。</p><p role="alert"></p>' +
        '<footer><button class="reset" hidden>恢复默认位置</button><button class="change">更改文件夹…</button></footer>';
    root.append(dialog); document.body.append(host);
    const previous = document.activeElement;
    const reset = dialog.querySelector<HTMLButtonElement>('.reset')!;
    const change = dialog.querySelector<HTMLButtonElement>('.change')!;
    const error = dialog.querySelector<HTMLElement>('[role=alert]')!;
    async function update(action: 'read' | 'choose' | 'reset') {
        reset.disabled = change.disabled = true; error.textContent = '';
        try {
            const loc: Location = await ipcRenderer.invoke('downloads:storage',action);
            const folder = dialog.querySelector('output')!;
            folder.textContent = loc.custom ? loc.path : '应用默认目录';
            folder.title = loc.path;
            reset.hidden = !loc.custom;
        } catch (e) {
            error.textContent = String(e instanceof Error ? e.message : e).split('Error: ').pop() || '未能更改下载位置';
        } finally { reset.disabled = change.disabled = false; }
    }
    reset.onclick = () => { void update('reset'); };
    change.onclick = () => { void update('choose'); };
    dialog.querySelector<HTMLButtonElement>('.close')!.onclick = () => dialog.close();
    dialog.onclose = () => { host.remove(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true}); };
    dialog.showModal();
    void update('read');
}

export function mountDownloadSettings(): void {
    if (!/^\/v\/settings(?:\/|$)/.test(location.pathname)) return;
    const appearance = document.querySelector('a[href$="/settings/appearance"]');
    if (!appearance || appearance.parentElement?.querySelector('#fntv-storage-nav')) return;
    const nav = document.createElement('button'); nav.type = 'button'; nav.id = 'fntv-storage-nav';
    nav.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 3v11m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg><span>下载设置</span>';
    nav.onclick = openDownloadSettings; appearance.after(nav);
}
