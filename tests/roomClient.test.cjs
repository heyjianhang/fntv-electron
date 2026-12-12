const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { RoomClient } = require('../dest/modules/watch_together/client');

async function startService(t, key = '') {
    const dir = mkdtempSync(join(tmpdir(), 'fntv-rooms-'));
    const binary = join(dir, 'rooms' + (process.platform === 'win32' ? '.exe' : ''));
    execFileSync('go', ['build', '-o', binary, '.'], { cwd: join(__dirname, '../services/watch-together') });
    const child = spawn(binary, ['-listen', '127.0.0.1:0'], {
        env: {...process.env, WATCH_TOGETHER_KEY:key, WATCH_TOGETHER_SINGLE_NAS:key?'1':'0'},
    });
    const done = once(child, 'exit');
    t.after(async () => {
        child.kill();
        await done;
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    const [line] = await once(child.stderr, 'data');
    const address = line.toString().match(/127\.0\.0\.1:(\d+)/)?.[0];
    assert.ok(address && !address.endsWith(':0'), line.toString());
    return 'http://' + address;
}

test('两个客户端使用真实房间服务，在长轮询中同步播放、暂停、跳转、倍速和返回', async t => {
    const server = await startService(t);
    const a = new RoomClient(server, 'http://nas:5666', { nickname: '北', avatar: 'cat' });
    const b = new RoomClient(server, 'http://nas:5666/', { nickname: '南', avatar: 'fox' });
    const first = await a.create({ item: 'ep_1', media: 'm_a', title: '小城良方 · 第26集', position: 16, rate: 1, paused: true }, false);
    assert.ok(!('token' in first));
    assert.equal((await b.list())[0].members[0].nickname, '北');
    assert.deepEqual(await b.inspect(first.code), { item: 'ep_1', media: 'm_a' });
    const member = await b.join(first.code);
    assert.notEqual(first.id, member.id);
    let state = await a.watch(first.version);
    assert.equal(state.events[0].action, 'join');
    for (const [action, position, paused, rate] of [['play',16,false,1],['seek',60,false,1],['rate',62,false,2],['pause',64,true,2]]) {
        const watch = a.watch(state.version);
        await b.control(action, {position, paused, rate});
        state = await watch;
        assert.equal(state.events.at(-1).actor.nickname, '南');
        assert.equal(state.events.at(-1).action, action);
        assert.equal(state.paused, paused);
        assert.equal(state.rate, rate);
        assert.ok(Math.abs(state.position - position) < 1);
    }
    await a.leave();
    assert.equal((await b.watch(state.version)).members.length, 1);
    await b.leave();
    assert.deepEqual(await a.list(), []);
});

test('专用服务允许持密钥的内外网账号同房，错误密钥无法查询与加入', async t => {
    const { roomServiceVersion } = require('../dest/modules/watch_together/health');
    const key = require('node:crypto').randomBytes(24).toString('hex');
    const address = await startService(t, key);
    const profile = {nickname:'小河',avatar:'cat'};
    const host = new RoomClient(address,'http://nas',profile,key);
    const guest = new RoomClient(address,'https://example.test',profile,key);
    const unknown = new RoomClient(address,'http://nas',profile);
    await assert.rejects(roomServiceVersion(address), /密钥/);
    await assert.rejects(roomServiceVersion(address,'wrong'), /密钥/);
    assert.ok(await roomServiceVersion(address,key));
    const state = await host.create({item:'ep1',media:'m1',title:'测试',position:10,rate:1,paused:true},false);
    await assert.rejects(unknown.list(),/密钥/);
    await assert.rejects(unknown.join(state.code),/密钥/);
    assert.equal((await guest.list())[0].code,state.code);
    assert.equal((await guest.join(state.code)).members.length,2);
    await guest.leave();
    await host.leave();
});

test('外部连接密钥仅通过 HTTPS 使用，拒绝损坏的证书', () => {
    const { roomCredentials } = require('../dest/modules/watch_together/transport');
    const key = 'a'.repeat(32);
    assert.throws(() => roomCredentials(new URL('http://rooms.example.org'),key), /HTTPS/);
    assert.throws(() => roomCredentials(new URL('https://rooms.example.org'),'fntv1.'+key+'.YWJj'), /证书/);
    assert.equal(roomCredentials(new URL('https://rooms.example.org'),key).secret,key);
});
