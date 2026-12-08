'use strict';
function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
}
function button(label, cls) {
    const b = node('button', cls, label);
    b.type = 'button';
    return b;
}
const glyphs = {
    pause: '<path d="M8 5v14m8-14v14" stroke-width="2.7"/>',
    resume: '<path d="m8 5 11 7-11 7z"/>',
    play: '<path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
    settings: '<path d="M3 7h5m4 0h9M3 17h10m4 0h4"/><circle cx="10" cy="7" r="2.4"/><circle cx="15" cy="17" r="2.4"/>',
    retry: '<path d="M4 10a8 8 0 1 1 .5 6M4 4v6h6"/>',
    remove: '<path d="M3.5 6.5h17M9 6.5V4h6v2.5M6 7l.9 12a1.4 1.4 0 0 0 1.5 1.3h7.2a1.4 1.4 0 0 0 1.5-1.3L18 7m-8 3v7m4-7v7"/>',
    more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>',
};
function iconControl(control, icon, label) {
    if (control.dataset.icon !== icon) {
        control.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + glyphs[icon] + '</svg>';
        control.dataset.icon = icon;
    }
    control.title = label;
    control.setAttribute('aria-label',label);
}
function bytes(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + ' ' + units[i];
}
function watchLabel(d) {
    if (d?.watched) return '已看完';
    if (!d?.position || !d.duration) return '未观看';
    return '已看 ' + Math.min(99, Math.max(1, Math.floor(d.position / d.duration * 100))) + '%';
}
function artwork() {
    const wrap = node('span', 'artwork');
    wrap.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>';
    const img = node('img'); img.alt = ''; img.hidden = true; wrap.append(img);
    return {wrap,img};
}
function paintArt(art, src) {
    if (src && art.img.getAttribute('src') !== src) { art.img.src = src; art.img.hidden = false; }
}
function syncChildren(parent, elements) {
    const keep = new Set(elements);
    for (const el of Array.from(parent.children)) if (!keep.has(el)) el.remove();
    elements.forEach((el, i) => { if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] || null); });
}
const stateLabels = { queued: '等待下载', downloading: '正在下载', paused: '已暂停', failed: '下载失败', completed: '已下载' };
function mount(root, api) {
    const view = node('div','view'), tabs = node('nav','tabs'), list = node('div','list');
    tabs.setAttribute('aria-label','下载视图');
    const empty = node('p','empty'), notice = node('p','notice');
    notice.setAttribute('role','status'); notice.hidden = true;
    const buttons = ['下载任务','已下载'].map(label => {
        const b = button(label); const count = node('span','count'); b.append(count); tabs.append(b);
        return {b,count};
    });
    const settings = button('','settings-action action');
    iconControl(settings,'settings','下载设置');
    settings.onclick = () => api.settings();
    tabs.append(settings);
    view.append(tabs,notice,list,empty); root.append(view);
    const cards = new Map(), groups = new Map(), metadata = new Map(), samples = new Map();
    const expanded = [new Map(),new Map()];
    let saved = false, chosen = false, items = [], disposed = false, polling = false, loadingMeta = false;
    function report(err) { notice.textContent = String(err?.message || err).split('Error: ').pop(); notice.hidden = false; }
    function card(id, withCover) {
        const art = withCover ? artwork() : null;
        const row = node('div','row'), info = node('div','info'), title = node('div','name');
        const sub = node('div','detail'), meter = node('div','meter'), progress = node('progress'), percent = node('span','percent');
        const actions = node('div','actions'), main = button('','action'), remove = button('','action remove');
        const more = node('details','more'), summary = node('summary','action');
        iconControl(remove,'remove','移除下载'); remove.dataset.action = 'remove';
        iconControl(summary,'more','更多操作');
        summary.setAttribute('aria-label','更多操作'); const menu = node('div','menu');
        for (const [label,key] of [['使用本地播放器打开','external'],['在文件夹中显示','show']]) {
            const b = button(label); b.dataset.action = key; menu.append(b);
        }
        row.dataset.id = id; more.append(summary,menu); meter.append(progress,percent); info.append(title,sub);
        const ordinal = withCover ? null : node('span','episode-number');
        if (art) row.append(art.wrap);
        else row.append(ordinal);
        actions.append(main,remove,more); row.append(info,meter,actions);
        return {row,art,ordinal,title,sub,meter,progress,percent,main,more};
    }
    function episodeOf(t) {
        if (t.details) return t.details.episode;
        const m = /^(.*?) · 第(\d+)季 第(\d+)集$/.exec(t.title);
        return m ? {series:m[1],seriesId:m[1],season:Number(m[2]),number:Number(m[3]),name:''} : undefined;
    }
    function paintRow(t) {
        const ep = episodeOf(t);
        const withCover = !ep;
        let c = cards.get(t.id);
        if (!c || Boolean(c.art) !== withCover) {
            c = card(t.id, withCover);
            cards.set(t.id, c);
        }
        if (ep) {
            c.ordinal.textContent = String(ep.number).padStart(2,'0');
            c.ordinal.title = '第 ' + ep.number + ' 集';
            c.ordinal.setAttribute('aria-label',c.ordinal.title);
            c.title.textContent = ep.name || c.ordinal.title;
        } else c.title.textContent = t.title;
        c.title.title = c.title.textContent;
        if (c.art) paintArt(c.art, metadata.get(t.id)?.cover);
        const canPlay = t.state === 'completed';
        const action = canPlay ? [('position' in (t.details || {}) && t.details.position > 0 && !t.details.watched) ? '继续播放' : '播放','play']
            : t.state === 'failed' ? ['重试','resume'] : t.state === 'paused' ? ['继续下载','resume'] : ['暂停下载','pause'];
        c.main.dataset.action = action[1];
        iconControl(c.main,t.state === 'failed' ? 'retry' : action[1],action[0]);
        c.more.hidden = !canPlay;
        c.row.dataset.state = t.state;
        c.meter.hidden = canPlay; c.progress.max = t.totalBytes || 1;
        if (t.totalBytes) c.progress.value = t.receivedBytes; else c.progress.removeAttribute('value');
        c.progress.setAttribute('aria-label',t.title + '下载进度');
        c.percent.textContent = t.totalBytes ? Math.floor(t.receivedBytes / t.totalBytes * 100) + '%' : '—';
        const speed = samples.get(t.id)?.speed;
        c.sub.textContent = canPlay ? [watchLabel(t.details),bytes(t.receivedBytes),t.extension.toUpperCase()].join(' · ')
            : [t.message || stateLabels[t.state],bytes(t.receivedBytes) + (t.totalBytes ? ' / ' + bytes(t.totalBytes) : ''),
                t.state === 'downloading' && speed > 0 ? bytes(speed) + '/s' : ''].filter(Boolean).join(' · ');
        c.sub.title = c.sub.textContent;
        return c.row;
    }
    function paintGroup(key, episodes) {
        let g = groups.get(key);
        if (!g) {
            const wrap=node('section','group'), toggle=button('','group-heading'), art=artwork(), info=node('span','info');
            const title=node('span','name'), sub=node('span','detail'), arrow=node('span','chevron'), children=node('div','episodes');
            arrow.setAttribute('aria-hidden','true');
            info.append(title,sub); toggle.append(art.wrap,info,arrow); wrap.append(toggle,children);
            toggle.addEventListener('click',()=>{ expanded[Number(saved)].set(key,toggle.getAttribute('aria-expanded') !== 'true'); render(); });
            g={wrap,toggle,art,title,sub,children,seasonHeadings:new Map()}; groups.set(key,g);
        }
        const open = expanded[Number(saved)].get(key) ?? !saved;
        g.toggle.setAttribute('aria-expanded',String(open)); g.children.hidden = !open;
        g.title.textContent = episodeOf(episodes[0]).series;
        const total = episodes.reduce((s,t)=>s+t.receivedBytes,0);
        const active = episodes.filter(t => t.state === 'downloading').length;
        const common = episodes.every(t => t.state === episodes[0].state) ? stateLabels[episodes[0].state] : '';
        const seasonNumbers = new Set(episodes.map(t => episodeOf(t).season));
        const seasonName = number => number === 0 ? '特别篇' : '第 ' + number + ' 季';
        const seasonSummary = seasonNumbers.size === 1 ? seasonName(episodeOf(episodes[0]).season) : seasonNumbers.size + ' 季';
        g.sub.textContent = [seasonSummary, episodes.length + ' 集', total ? bytes(total) : '', saved ? '' : active ? active + ' 集下载中' : common].filter(Boolean).join(' · ');
        paintArt(g.art,episodes.map(t=>metadata.get(t.id)?.cover).find(Boolean));
        const sorted = episodes.slice().sort((a,b)=>episodeOf(a).season-episodeOf(b).season || episodeOf(a).number-episodeOf(b).number);
        const rows = [];
        let lastSeason;
        if (open) for (const t of sorted) {
            const season = episodeOf(t).season;
            if (seasonNumbers.size > 1 && season !== lastSeason) {
                if (!g.seasonHeadings.has(season)) g.seasonHeadings.set(season,node('h3','season-heading',seasonName(season)));
                rows.push(g.seasonHeadings.get(season));
            }
            lastSeason = season;
            rows.push(paintRow(t));
        }
        syncChildren(g.children,rows);
        return g.wrap;
    }
    function render() {
        if (disposed) return;
        const complete = items.filter(t=>t.state==='completed').length;
        if (!chosen && items.length) { saved = complete === items.length; chosen = true; }
        buttons.forEach(({b,count},i)=>{ b.setAttribute('aria-pressed',String(Boolean(i)===saved)); count.textContent = String(i ? complete : items.length-complete); });
        const visible=items.filter(t=>(t.state==='completed')===saved), bySeries=new Map();
        for (const t of visible) {
            const ep=episodeOf(t); if (!ep) continue;
            if (!bySeries.has(ep.seriesId)) bySeries.set(ep.seriesId,[]);
            bySeries.get(ep.seriesId).push(t);
        }
        const rows=[];
        for (const t of visible) {
            const ep=episodeOf(t);
            if (!ep) rows.push(paintRow(t));
            else if (bySeries.has(ep.seriesId)) {rows.push(paintGroup(ep.seriesId,bySeries.get(ep.seriesId)));bySeries.delete(ep.seriesId);}
        }
        syncChildren(list,rows);
        empty.hidden=visible.length>0;empty.textContent=saved ? '暂无已下载的影片' : '暂无下载任务';
    }
    async function hydrate() {
        if (loadingMeta) return;
        loadingMeta=true;
        try {
            for (const t of items) {
                if (disposed) break;
                if (metadata.has(t.id)) continue;
                metadata.set(t.id,{});
                try {const result=await api.details(t.id); metadata.set(t.id,result); if (result.details) t.details=result.details; render();} catch { /* 仍可查看任务。 */ }
            }
        } finally { loadingMeta=false; }
    }
    async function refresh() {
        if (polling || disposed) return;
        polling=true;
        try {
            items=await api.list(); const now=performance.now();
            for (const t of items) {
                const prev=samples.get(t.id); const speed=prev && now>prev.time ? Math.max(0,(t.receivedBytes-prev.bytes)*1000/(now-prev.time)) : 0;
                samples.set(t.id,{time:now,bytes:t.receivedBytes,speed});
                if (!t.details && metadata.get(t.id)?.details) t.details=metadata.get(t.id).details;
            }
            render(); void hydrate();
        } catch(err){report(err);} finally {polling=false;}
    }
    buttons.forEach(({b},i)=>b.addEventListener('click',()=>{chosen=true;saved=Boolean(i);render();}));
    list.addEventListener('click',async event=>{
        const b=event.target.closest('button[data-action]');
        if (!b || b.disabled) return;
        b.disabled=true;notice.hidden=true;b.closest('details')?.removeAttribute('open');
        try{await api.action(b.closest('[data-id]').dataset.id,b.dataset.action);await refresh();}
        catch(err){report(err);}finally{b.disabled=false;}
    });
    const timer=setInterval(refresh,900);void refresh();
    return ()=>{disposed=true;clearInterval(timer);};
}
module.exports={mount};
