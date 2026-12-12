const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { readProfile, saveProfile, readRoomAddress, saveRoomAddress } = require('../dest/modules/watch_together/profileStore');
const { memberProfile } = require('../dest/modules/watch_together/profile');
const { normalizeRoomAddress, roomServiceVersion } = require('../dest/modules/watch_together/health');

test('同一台 NAS 共用服务地址，房间资料按账号隔离', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fntv-room-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const a = {serverId:'https://nas.local', accountId:'alice'};
    const b = {...a, accountId:'bob'};
    const before = readProfile(dir,a);
    assert.deepEqual(memberProfile(before), {nickname:'alice',avatar:'initial'});
    saveProfile(dir,a,before.scope,{nickname:' 小北 ',avatar:'fox'});
    assert.equal(readProfile(dir,a).profile.nickname,'小北');
    assert.equal(readProfile(dir,b).profile.avatar,'initial');
    assert.throws(() => saveProfile(dir,b,before.scope,before.profile), /切换/);
    assert.throws(() => saveProfile(dir,a,before.scope,{nickname:'a\nb',avatar:'initial'}), /单行/);
    saveRoomAddress(dir,a.serverId,'https://rooms.test/prefix');
    assert.equal(readRoomAddress(dir,b.serverId),'https://rooms.test/prefix');
    assert.equal(readRoomAddress(dir,'https://other-nas.test'),'');
});

test('测试连接使用路径前缀并校验版本及服务身份', async t => {
    const server = http.createServer((req,res) => {
        assert.equal(req.headers.authorization, undefined);
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify(req.url === '/room/healthz' ?
            {service:'fntv-watch-together', version:1, rooms:1, release:'2.6.2-room.1'} :
            req.url==='/old/healthz' ? {service:'fntv-watch-together',version:1} : {service:'another'}));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const host = 'http://127.0.0.1:' + server.address().port;
    assert.equal(await roomServiceVersion(host+'/room/'),'2.6.2-room.1');
    await assert.rejects(roomServiceVersion(host+'/old'), /升级/);
    await assert.rejects(roomServiceVersion(host), /不是一起看/);
    assert.throws(()=>normalizeRoomAddress('https://user:pass@localhost/'));
    assert.throws(()=>normalizeRoomAddress('file:///tmp'));
});

test('共享由当前账号主动开启，重启保留，切换用户或房间服务不会自动公开', t => {
    const dir=mkdtempSync(path.join(os.tmpdir(),'fntv-sharing-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const { readSharing, saveSharing }=require('../dest/modules/watch_together/profileStore');
    const a={serverId:'https://nas.local',accountId:'alice'};
    const address='https://rooms.example';
    assert.equal(readSharing(dir,a,address),false);
    saveSharing(dir,a,address,true);
    assert.equal(readSharing(dir,a,address),true);
    assert.equal(readSharing(dir,{...a,accountId:'bob'},address),false);
    assert.equal(readSharing(dir,{...a,serverId:'https://other.local'},address),false);
    assert.equal(readSharing(dir,a,'https://other.example'),false);
    assert.equal(readSharing(dir,a,''),false);
    const old=readProfile(dir,a);
    saveProfile(dir,a,old.scope,{nickname:'小明',avatar:'cat'});
    assert.equal(readSharing(dir,a,address),true);
    saveSharing(dir,a,address,false);
    assert.equal(readSharing(dir,a,address),false);
});
