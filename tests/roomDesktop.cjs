// npm run test:rooms:desktop 运行于独立的临时目录，无需 NAS 或实际账号。
const { app } = require('electron');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const http = require('node:http');
const assert = require('node:assert/strict');
const delay = require('node:timers/promises').setTimeout;
const dist = process.env.ROOM_TEST_APP ? join(process.env.ROOM_TEST_APP, 'Contents/Resources/app.asar/dest') : join(__dirname,'../dest');
const tmp = mkdtempSync(join(app.getPath('temp'), 'together-test-'));
app.setPath('home', tmp);
app.setPath('userData', tmp);
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const media = Buffer.alloc(44 + 8000 * 60, 128);
media.write('RIFF'); media.writeUInt32LE(media.length - 8,4); media.write('WAVEfmt ',8);
media.writeUInt32LE(16,16); media.writeUInt16LE(1,20); media.writeUInt16LE(1,22);
media.writeUInt32LE(8000,24); media.writeUInt32LE(8000,28); media.writeUInt16LE(1,32);
media.writeUInt16LE(8,34); media.write('data',36); media.writeUInt32LE(media.length-44,40);

let videoRequests = 0;
let videoLoads = 0;
let available = true;
const nas = http.createServer((req, res) => {
    if (req.url.startsWith('/v/api/v1/media/range/')) {
        videoRequests++;
        res.setHeader('Cache-Control','no-store');
        const start = Number(/bytes=(\d+)/.exec(req.headers.range || '')?.[1] || 0);
        res.setHeader('Content-Type','audio/wav');
        res.setHeader('Accept-Ranges','bytes');
        if (req.headers.range) { res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${media.length-1}/${media.length}`); }
        res.end(media.subarray(start)); return;
    }
    if (req.url.endsWith('/v/api/v1/play/info')) {
        let body = '';
        req.on('data',chunk=>{body+=chunk});
        req.on('end',()=>{
            const data=body.includes('ep2') ?
                {guid:'ep2',media_guid:'m1',type:'Episode',item:{type:'Episode',title:'新的旅程',tv_title:'测试剧集',season_number:1,episode_number:2,play_item_guid:'ep2'}} :
                {guid:'ep1',media_guid:'m1',type:'Movie',ts:4,item:{title:'测试影片',duration:60,play_item_guid:'ep1'}};
            res.setHeader('Content-Type','application/json');
            res.end(JSON.stringify({code:0,data}));
        });
        return;
    }
    if (req.url.startsWith('/v/api/')) {
        res.setHeader('Content-Type','application/json');
        const data = req.url.includes('stream/list') ?
            {video_streams:available?[{media_guid:'m1'}]:[],files:[{guid:'m1',size:media.length,path:'test.mp4',timestamp:100}]} :
            {guid:'ep1',media_guid:'m1',type:'Movie',ts:4,item:{title:'测试影片',duration:60,play_item_guid:'ep1'}};
        res.end(JSON.stringify({code:0,data})); return;
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<body style="background:#19191b;color:#eee;font:16px sans-serif">' +
        (req.url.startsWith('/v/video/') ? '<div class="xgplayer"><div id="test-title" class="mt-2 flex size-full items-center justify-between" style="display:flex;align-items:center;height:28px;margin:21px 20px 16px">' +
        '<div style="flex:1">测试影片</div><div id="test-info" class="ml-2 flex size-7 shrink-0 items-center" style="margin-left:8px;display:flex;align-items:center;width:28px;height:28px">ⓘ</div></div>' +
        '<video controls autoplay muted src="/v/api/v1/media/range/m1?play='+(++videoLoads)+'"></video></div>' :
        '<header style="display:flex;justify-content:space-between;padding:32px"><div><div class="truncate text-2xl">首页</div></div>' +
        '<div class="gap-base" style="display:flex;gap:16px"><div>搜索</div><div>账号</div><div>设置</div></div></header>' +
        '<a href="/v/settings/appearance">外观</a><main><div class="trim-ui__scrollbar--list-specific"></div><button class="semi-button-primary rounded-full min-w-20">播放</button></main>'));
});
let service, relay;
let offline = false;
async function run() {
    await app.whenReady();
    app.dock?.hide();
    require('electron').ipcMain.handle('log-message',()=>{});
    require('electron').ipcMain.on('get-play-button-config',e=>e.reply('play-button-config-info',{hideOriginalPlayButton:true}));
    nas.listen(0,'127.0.0.1');
    await once(nas,'listening');
    const origin = 'http://127.0.0.1:' + nas.address().port;
    const binary = join(tmp, process.platform==='win32'?'server.exe':'server');
    execFileSync('go',['build','-o',binary,'.'],{cwd:join(__dirname,'../services/watch-together')});
    service = spawn(binary,['-listen','127.0.0.1:0']);
    const address = 'http://' + (await once(service.stderr,'data'))[0].toString().match(/127\.0\.0\.1:\d+/)[0];
    const account = {serverId:origin,accountId:'测试用户',token:'test-only'};
    const config = require(dist+'/modules/fn_config/config');
    config.readConfig = () => ({domain:origin,account:account.accountId,token:account.token});
    const { saveRoomAddress } = require(dist+'/modules/watch_together/profileStore');
    // 给其中一个客户端单独断网，另一个客户端保持和房间服务的连接。
    relay = http.createServer((req,res)=>{
        if (offline) { res.destroy(); return; }
        const upstream = http.request(address+req.url,{headers:req.headers,method:req.method},r=>{
            res.writeHead(r.statusCode,r.headers);
            r.pipe(res);
        });
        res.on('close',()=>upstream.destroy());
        upstream.on('error',()=>res.destroy());
        req.pipe(upstream);
    });
    relay.listen(0,'127.0.0.1');
    await once(relay,'listening');
    saveRoomAddress(app.getPath('userData'),origin,'http://127.0.0.1:'+relay.address().port);
    const win = require(dist+'/main/common/mainwin').getMainWindow();
    const web = win.webContents;
    web.setBackgroundThrottling(false);
    const interceptor = require(dist+'/main/handlers/core/interceptor').getInstance();
    interceptor.init('persist:fntv');
    require(dist+'/main/handlers/plugins/downloads').init();
    interceptor.run();
    let localMediaResponses = 0;
    // 统计客户端本地流服务实际发出的响应，避免浏览器缓存或内部重定向使网络计数产生误判。
    require('node:diagnostics_channel').subscribe('http.server.response.finish',({request,response})=>{
        if (/^\/[\da-f-]{36}$/.test(request.url) && response.getHeader('Content-Type')==='video/mp4'
            && [206,200].includes(response.statusCode)) localMediaResponses++;
    });
    web.on('preload-error',(_,file,error)=>console.error('preload',file,error));
    require(dist+'/main/handlers/plugins/roomProfile').init();
    require(dist+'/main/handlers/plugins/watchTogether').init();
    const { RoomClient }=require(dist+'/modules/watch_together/client');
    const host=new RoomClient(address,origin,{nickname:'小北',avatar:'fox'});
    const first=await host.create({item:'ep1',media:'m1',title:'测试影片',paused:true,position:12,rate:1},false);
    const d=web.debugger; d.attach('1.3');
    async function withId(id, fn='function(){return this.textContent}', file) {
        const {root}=await d.sendCommand('DOM.getDocument',{depth:-1,pierce:true});
        const stack=[root];
        while (stack.length) {
            const n=stack.pop();
            if(n.attributes?.some((a,i)=>i%2===0 && a==='id' && n.attributes[i+1]===id)){
                if(file) return d.sendCommand('DOM.setFileInputFiles',{nodeId:n.nodeId,files:[file]});
                const {object}=await d.sendCommand('DOM.resolveNode',{nodeId:n.nodeId});
                const {result}=await d.sendCommand('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:fn,returnByValue:true,userGesture:true});
                return result.value;
            }
            stack.push(...n.children||[],...n.shadowRoots||[]);
        }
    }
    async function until(check,label) {
        for(let i=0;i<100;i++){ if(await check()) return; await delay(65); }

        throw new Error('等待超时 '+label+' '+web.getURL());
    }
    const click=id=>withId(id,'function(){this.click()}');
    async function checkLayout(id) {
        assert.ok(await withId(id,'function(){const r=this.getBoundingClientRect(); return r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth && r.top>=32 && r.bottom<=innerHeight;}'), '控件在窗口内 '+id);
    }
    await win.loadURL(origin+'/v/settings/appearance#fntv-room-settings');
    await until(()=>withId('upload-avatar','function(){return true}'),'上传头像入口');
    const fs = require('node:fs');
    const testImage = join(tmp,'portrait.png');
    const png=await web.executeJavaScript(`(()=>{
        const canvas=document.createElement('canvas');
        canvas.width=232;canvas.height=128;
        const context=canvas.getContext('2d');
        context.fillStyle='#2067ef';context.fillRect(0,0,232,128);
        return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    fs.writeFileSync(testImage,Buffer.from(png,'base64'));
    await withId('avatar-file',undefined,testImage);
    const preview='function(){return this.querySelector("img")?.naturalWidth===96}';
    await until(()=>withId('avatar-preview',preview),'上传后显示方形缩略图');
    await click('save-profile');
    await until(async()=>(await withId('feedback'))?.includes('已保存'),'头像保存');
    await win.loadURL(origin+'/v/settings/appearance?reload=1#fntv-room-settings');
    await until(()=>withId('avatar-preview',preview),'重新加载头像');
    const saved= require(dist+'/modules/watch_together/profileStore').readProfile(app.getPath('userData'),account);
    assert.match(saved.profile.avatar,/^data:image\/jpeg;base64,/);
    if (process.env.ROOM_TEST_CONFIG) {
        await withId('connection-file',undefined,process.env.ROOM_TEST_CONFIG);
        await until(async()=>(await withId('connection'))?.includes('已导入'),'导入外部配置');
        await click('test');
        await until(async()=>(await withId('connection'))?.includes('已连接'),'验证外部服务连接');
        console.log('已验证外部配置与服务连接');
    }
    const testConfig = join(tmp,'test.fntv-room.json');
    fs.writeFileSync(testConfig,JSON.stringify({address:'http://127.0.0.1:'+relay.address().port,key:''}));
    await withId('connection-file',undefined,testConfig);
    await until(async()=>(await withId('connection'))?.includes('已导入'),'导入房间配置');
    await click('save-address');
    await until(async()=>(await withId('connection'))?.includes('已保存'),'验证并保存配置');
    await win.loadURL(origin+'/v/');
    await until(()=>withId('room-trigger','function(){return true}'),'首页入口');
    await click('room-trigger');
    await until(async()=>(await withId('room-lobby'))?.includes('测试影片'),'房间列表');
    assert.ok((await withId('room-lobby')).includes('小北'));
    await checkLayout('room-trigger');
    await checkLayout('room-lobby');
    assert.equal(await withId('room-code'),undefined);
    assert.equal(await withId('room-create'),undefined);
    assert.ok(!(await withId('room-lobby')).includes('邀请码'));
    assert.equal(await withId('room-sharing','function(){return this.getAttribute("aria-checked")}'),'false');
    if (process.env.ROOM_SHOTS) fs.writeFileSync(join(process.env.ROOM_SHOTS,'home.png'),(await web.capturePage({x:win.getContentSize()[0]-520,y:0,width:520,height:340})).toPNG());
    available = false;
    await click('room-join-'+first.code);
    await until(async()=>(await withId('room-lobby'))?.includes('无法播放'),'片源权限');
    assert.equal((await host.watch(0)).members.length,1);
    available = true;
    await click('room-join-'+first.code);
    await until(()=>web.getURL().includes('/v/video/ep1?media_guid=m1'),'进入播放器');
    const playing = expr => web.executeJavaScript('(()=>{const v=document.querySelector("video");return v && ('+expr+')})()');
    await until(()=>playing('v.paused && Math.abs(v.currentTime-12)<.4'),'入房对齐');
    const uploaded=(await host.watch(0)).members.find(m=>m.nickname==='测试用户');
    assert.equal(uploaded.avatar,'photo');
    assert.match(await host.photo(first.code,uploaded.id),/^data:image\/jpeg;base64,/);
    await until(()=>withId('room-trigger',preview),'房间内显示上传头像');
    const aligned='function(){const r=this.getBoundingClientRect(), info=document.getElementById("test-info").getBoundingClientRect();return Math.abs(r.y+r.height/2-info.y-info.height/2)<.5 && r.right<info.left}';
    assert.ok(await withId('room-trigger',aligned),'头像与播放详情按钮垂直居中');
    await click('room-trigger');
    assert.ok(!(await withId('room-lobby')).includes('邀请码'));
    assert.ok((await withId('room-lobby')).includes('小北'));
    if (process.env.ROOM_SHOTS) fs.writeFileSync(join(process.env.ROOM_SHOTS,'player.png'),(await web.capturePage({x:win.getContentSize()[0]-420,y:0,width:420,height:260})).toPNG());
    await web.executeJavaScript('document.getElementById("test-title").style.opacity="0"');
    await until(()=>withId('room-lobby','function(){return this.hidden}'),'标题隐藏时收起菜单');
    assert.equal(await withId('room-trigger','function(){return this.checkVisibility({checkOpacity:true})}'),false);
    await web.executeJavaScript('document.getElementById("test-title").style.opacity="1"');
    assert.ok(await withId('room-trigger',aligned),'标题恢复后头像对齐');
    await host.control('play',{position:19,paused:false,rate:1});
    await until(()=>playing('!v.paused && v.currentTime>=19'),'远端播放');
    await playing('(v.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true})),v.pause())');
    await until(async()=>(await host.watch(0)).paused,'本地暂停');
    assert.ok(videoRequests>0);
    offline = true;
    relay.closeAllConnections();
    await until(async()=>(await withId('room-notice'))?.includes('正在重连'),'断网重试');
    await host.control('seek',{position:35,paused:true,rate:1.5});
    offline = false;
    await until(()=>playing('v.paused && Math.abs(v.currentTime-35)<.4 && v.playbackRate===1.5'),'重连后重新对齐');
    await host.control('seek',{position:15,paused:true,rate:1.5});
    await until(async()=>(await withId('room-notice'))?.includes('小北快退'),'带头像的快退提示');
    for (const nickname of ['小林','小宋']) await new RoomClient(address,origin,{nickname,avatar:'panda'}).join(first.code);
    await until(async()=>(await withId('room-trigger'))?.includes('+2'),'头像折叠');
    assert.equal(await withId('room-trigger','function(){return this.querySelectorAll(".face").length}'),3);
    assert.ok((await withId('room-notice')).includes('🐼小宋加入'));
    await checkLayout('room-notice');
    await checkLayout('room-trigger');
    assert.ok(web.navigationHistory.canGoBack());
    web.navigationHistory.goBack();
    await until(async()=>(await host.watch(0)).members.length===3,'返回退房');
    const library = require(dist+'/main/common/downloads').downloadsFor(account);
    const source = await require(dist+'/modules/downloads/nas').resolveSource(account,'ep1',0);
    library.add(source);
    await until(()=>library.list()[0]?.state==='completed','下载测试原片');
    const downloadedAt = videoRequests;
    await web.session.clearCache();
    await win.loadURL(origin+'/v/');
    await until(()=>withId('room-trigger','function(){return true}'),'返回首页');
    await click('room-trigger');
    const shared = value => withId('room-sharing','function(){return !this.disabled && this.getAttribute("aria-checked")==="'+value+'"}');
    await until(()=>shared(false),'主动加入不会开启后续共享');
    await click('room-sharing');
    await until(()=>shared(true),'首页共享已开启');
    await win.loadURL(origin+'/v/movie/ep1');
    await delay(120);
    assert.equal((await host.list()).length,1,'详情页不公开观看状态');
    await win.loadURL(origin+'/v/video/ep1?media_guid=m1');
    await until(()=>playing('v.readyState>=2 && !v.paused'),'普通播放');
    await until(async()=>(await host.list()).length===2,'自动共享');
    await until(()=>withId('room-trigger',preview),'播放中自动显示头像');
    await playing('(v.currentTime=24,v.pause(),true)');
    await until(()=>playing('v.paused && Math.abs(v.currentTime-24)<.2'),'保留本机续播位置');
    assert.equal(videoRequests,downloadedAt,'完整原片应走本地');
    await until(()=>localMediaResponses>0,'本地原片流响应');
    const mine=(await host.list()).find(r=>r.code!==first.code);
    assert.ok(mine && mine.members[0].nickname==='测试用户');
    const friend=new RoomClient(address,origin,{nickname:'朋友',avatar:'koala'});
    await friend.join(mine.code);
    await until(async()=>{
        const state=await friend.watch(0);
        return state.paused && Math.abs(state.position-24)<.5;
    },'好友直接加入同步进度');
    await friend.control('seek',{position:13,paused:true,rate:1});
    await until(()=>playing('v.paused && Math.abs(v.currentTime-13)<.5'),'被加入后同步对方跳转');
    await friend.leave();
    await win.loadURL(origin+'/v/video/ep2?media_guid=m1');
    await until(async()=>{
        const list=await host.list();
        return list.length===2 && list.some(r=>r.title==='测试剧集 · 第1季 · 第2集') && !list.some(r=>r.code===mine.code);
    },'切集后旧状态消失，列表显示新剧名和季集');
    await until(()=>withId('room-trigger',preview),'切集后共享成员显示');
    await web.executeJavaScript('document.getElementById("test-title").style.display="none"');
    assert.ok(await withId('room-trigger','function(){return !this.getClientRects().length}'),'控制栏收起时头像也收起');
    await web.executeJavaScript('document.getElementById("test-title").style.display="flex"');
    assert.ok(await withId('room-trigger',aligned),'控制栏显示后位置正确');
    await win.loadURL(origin+'/v/');
    await until(async()=>(await host.list()).length===1,'返回后空房清理');
    await until(()=>withId('room-trigger','function(){return true}'),'首页共享状态');
    await click('room-trigger');
    await until(()=>shared(true),'返回后保留开关');
    await until(()=>withId('room-join-'+first.code,'function(){return true}'),'直接加入已有观看');
    await click('room-join-'+first.code);
    await until(()=>web.getURL().includes('/v/video/ep1'),'开启共享后加入');
    await until(()=>playing('v.paused && Math.abs(v.currentTime-15)<.5'),'进入同一房间');
    await until(()=>localMediaResponses>=2,'加入后原片来自本地');
    assert.equal((await host.list()).length,1,'加入时不能额外开房');
    await web.executeJavaScript('history.pushState(null, "", "/v/"); document.querySelector("video").remove()');
    await until(async()=>(await host.watch(0)).members.length===3,'单页返回自动退房');
    await win.loadURL(origin+'/v/video/ep1?media_guid=m1');
    await until(()=>withId('room-trigger',preview),'普通播放再次自动共享');
    await click('room-trigger');
    await until(()=>shared(true),'播放中查看开关');
    await click('room-sharing');
    await until(async()=>(await host.list()).length===1,'关闭后撤销公开状态');
    assert.ok(await playing('!v.paused'),'关闭共享继续本机播放');
    await win.loadURL(origin+'/v/video/ep1?media_guid=m1');
    await until(()=>playing('v.readyState>=2 && !v.paused'),'关闭后继续正常播放');
    await playing('(v.pause(),v.currentTime=26,true)');
    await click('room-trigger');
    await until(()=>shared(false),'关闭状态在新页面保留');
    assert.equal((await host.list()).length,1);
    await click('room-sharing');
    await until(()=>withId('room-trigger',preview),'播放中打开共享');
    const next=(await host.list()).find(r=>r.code!==first.code);
    assert.ok(next);
    const guest = new RoomClient(address,origin,{nickname:'新朋友',avatar:'fox'});
    const joined=await guest.join(next.code);
    assert.ok(!joined.private && joined.paused && Math.abs(joined.position-26)<.3,'原地共享保留暂停和当前进度');
    await guest.leave();
    await win.loadURL(origin+'/v/');
    await until(async()=>(await host.list()).length===1,'最后一人返回清理');
    await win.loadURL('about:blank');
    console.log('桌面端已通过共享开关、切集、直接加入、标题对齐与显隐、权限、双向控制、断线恢复、头像、返回和本地原片测试');
}
process.on('uncaughtException',e=>{console.error(e);finish(1)});
run().then(()=>finish(0),e=>{console.error(e);finish(1)});
async function finish(code) {
    if(service && service.exitCode===null) { const exited=once(service,'exit'); service.kill(); await exited; }
    relay?.close();
    nas.close();
    app.once('quit',()=>{try {rmSync(tmp,{recursive:true,force:true});}catch{}});
    app.exit(code);
}
