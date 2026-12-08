import { ipcRenderer } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HookType, registerHook } from '../core/hooks';
import { avatars, type AvatarId, type ProfileSettings } from '../../modules/watch_together/profile';

const hash = '#fntv-room-settings';
const navId = 'fntv-room-settings-nav';
let panel: HTMLElement | undefined;
let shellStyles: CSSStyleSheet | undefined;

function message(error: unknown): string {
    return String(error instanceof Error ? error.message : error).split('Error: ').pop() || '操作失败';
}

async function render(host: HTMLElement): Promise<void> {
    const root = host.attachShadow({ mode: 'closed' });
    const styles = new CSSStyleSheet();
    styles.replaceSync(readFileSync(join(__dirname, '../../../resource/watch-together/settings.css'), 'utf8'));
    root.adoptedStyleSheets = [styles];
    const main = document.createElement('main');
    root.append(main);
    let saved: ProfileSettings & { address: string };
    try { saved = await ipcRenderer.invoke('room:read-profile'); }
    catch (error) { main.textContent = message(error); return; }
    if (!host.isConnected) return;
    main.innerHTML = '<section><h2>一起看服务器</h2><label for="address">服务器地址</label><input id="address" type="url" spellcheck="false" placeholder="http://nas.local:8787">' +
        '<div class="row"><button id="test">测试连接</button><button id="save-address" class="primary">保存地址</button><output id="connection" role="status"></output></div></section>' +
        '<section><h2>我的房间资料</h2><label for="nickname">房间昵称</label><input id="nickname" autocomplete="off">' +
        '<fieldset><legend>房间头像</legend><div class="avatars"></div></fieldset><div class="row"><button class="primary" id="save-profile">保存资料</button><output id="feedback" role="status"></output></div></section>';
    function element<T extends HTMLElement>(selector: string): T {
        const node = main.querySelector<T>(selector);
        if (!node) throw new Error('设置控件未加载');
        return node;
    }
    const addr = element<HTMLInputElement>('#address'), nick = element<HTMLInputElement>('#nickname');
    const test = element<HTMLButtonElement>('#test'), saveAddress = element<HTMLButtonElement>('#save-address');
    const saveProfile = element<HTMLButtonElement>('#save-profile'), avatarList = element('.avatars');
    const connection = element('output#connection'), feedback = element('output#feedback');
    addr.value = saved.address;
    nick.value = saved.profile.nickname;
    nick.placeholder = saved.username;
    let avatar: AvatarId = saved.profile.avatar;
    function choices() {
        const first = Array.from(nick.value.trim() || saved.username)[0] || '我';
        for (const btn of Array.from(avatarList.querySelectorAll('button'))) {
            btn.setAttribute('aria-pressed', String(btn.dataset.id === avatar));
            if (btn.dataset.id === 'initial') btn.textContent = first;
        }
    }
    for (const option of [{ id: 'initial' as const, name:'首字头像', face:'', color:'#538a87' }, ...avatars]) {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset.id = option.id; b.title = option.name; b.setAttribute('aria-label', option.name);
        b.textContent = option.face; b.style.backgroundColor = option.color;
        b.onclick = () => { avatar = option.id; choices(); feedback.textContent = ''; };
        avatarList.append(b);
    }
    choices();
    nick.oninput = () => { choices(); feedback.textContent = ''; };
    addr.oninput = () => { connection.textContent = ''; };
    async function check(save: boolean) {
        test.disabled = saveAddress.disabled = addr.disabled = true;
        const address = addr.value.trim();
        connection.className = '';
        connection.textContent = address ? '正在连接…' : '';
        try {
            if (!save && !address) throw new Error('请先填写服务器地址');
            const result = await ipcRenderer.invoke('room:address', saved.scope, address, save);
            if (save) addr.value = result.address;
            connection.textContent = result.version ? (save ? '已保存，已连接 · ' : '已连接 · ') + result.version : '已清除地址';
        } catch (error) { connection.className = 'error'; connection.textContent = message(error); }
        finally { test.disabled = saveAddress.disabled = addr.disabled = false; }
    }
    test.onclick = () => { void check(false); };
    saveAddress.onclick = () => { void check(true); };
    saveProfile.onclick = async () => {
        saveProfile.disabled = true; feedback.className = ''; feedback.textContent = '';
        try {
            await ipcRenderer.invoke('room:save-profile', saved.scope, { nickname: nick.value, avatar });
            feedback.textContent = '资料已保存';
        } catch (error) { feedback.className = 'error'; feedback.textContent = message(error); }
        finally { saveProfile.disabled = false; }
    };
}

function sync() {
    const settings = /^https?:$/.test(location.protocol) && /^\/v\/settings(?:\/|$)/.test(location.pathname);
    const active = settings && location.hash === hash;
    if (!active && panel) {
        panel.parentElement?.removeAttribute('data-room-content');
        document.querySelectorAll('[data-room-caption]').forEach(el => el.removeAttribute('data-room-caption'));
        document.documentElement.removeAttribute('data-room-open');
        panel.remove(); panel = undefined;
    }
    if (!settings) return;
    const after = document.getElementById('fntv-storage-nav') || document.querySelector('a[href$="/settings/appearance"]');
    if (!after) return;
    if (!shellStyles) {
        shellStyles = new CSSStyleSheet();
        shellStyles.replaceSync(`
          #fntv-room-settings-nav {display:flex;align-items:center;gap:8px;height:40px;padding:8px 12px;color:var(--semi-color-text-1,#ccc);font-size:15px;border-radius:8px;text-decoration:none}
          #fntv-room-settings-nav:hover,html[data-room-open] #fntv-room-settings-nav {background:var(--semi-color-bg-1,#19191b)}
          html[data-room-open] #fntv-room-settings-nav {color:var(--semi-color-primary,#006bff)}
          html[data-room-open] a.trim-mc__sidebar--active-item {color:var(--semi-color-text-1)!important;background:transparent!important}
          [data-room-content]>:not(#fntv-room-panel){display:none!important}
          [data-room-caption]{font-size:0!important} [data-room-caption]::after{content:"一起看";font-size:20px}
        `);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, shellStyles];
    }
    let nav = document.getElementById(navId);
    if (!nav) {
        const link = document.createElement('a'); link.id = navId; link.href = hash;
        link.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><path d="M2 20c0-4 3-6 7-6s7 2 7 6M16 5c4 0 4 6 0 6m2 3c2 1 4 2 4 5"/></svg><span>一起看</span>';
        link.onclick = () => link.closest('.fixed.inset-0')?.querySelector<HTMLElement>(':scope > .absolute.inset-0')?.click();
        after.after(link); nav = link;
    }
    if (!active) { nav.removeAttribute('aria-current'); return; }
    nav.setAttribute('aria-current','page');
    const content = document.querySelector('.trim-ui__scrollbar--list-specific')?.parentElement;
    if (!content) return;
    content.previousElementSibling?.querySelector('.truncate.text-2xl')?.setAttribute('data-room-caption','');
    if (panel?.parentElement === content) return;
    panel?.remove();
    panel = document.createElement('section'); panel.id = 'fntv-room-panel'; panel.style.height = '100%';
    panel.setAttribute('aria-label','一起看设置');
    content.setAttribute('data-room-content',''); document.documentElement.setAttribute('data-room-open','');
    content.append(panel); void render(panel);
}
registerHook(HookType.OnReady, sync);
registerHook(HookType.OnDomChange, sync);
window.addEventListener('hashchange', sync);
window.addEventListener('popstate', sync);
