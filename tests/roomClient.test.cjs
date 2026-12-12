const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { RoomClient } = require('../dest/modules/watch_together/client');

async function startService(t) {
    const dir = mkdtempSync(join(tmpdir(), 'fntv-rooms-'));
    const binary = join(dir, 'rooms' + (process.platform === 'win32' ? '.exe' : ''));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('go', ['build', '-o', binary, '.'], { cwd: join(__dirname, '../services/watch-together') });
    const child = spawn(binary, ['-listen', '127.0.0.1:0']);
    const done = once(child, 'exit');
    t.after(async () => { child.kill(); await done; });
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
