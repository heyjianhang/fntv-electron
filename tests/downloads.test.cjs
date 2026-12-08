const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DownloadLibrary } = require('../dest/modules/downloads/library');

const payload = Buffer.alloc(384 * 1024);
for (let i = 0; i < payload.length; i++) payload[i] = (i * 7) % 251;
const source = { media: { serverId: 'nas', itemGuid: 'episode', mediaGuid: 'file' }, title: '第 1 集',
    revision: 'v1', extension: 'mkv', size: payload.length };

async function until(check) {
    for (let i = 0; i < 500; i++) {
        if (check()) return;
        await delay(10);
    }
    throw new Error('等待下载状态超时');
}

async function fixture(t, mode) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-download-'));
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.headers);
        const useRange = req.headers.range && mode !== 'ignore';
        const match = useRange && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
        let pos = match ? Number(match[1]) : 0;
        const limit = match && match[2] ? Number(match[2]) + 1 : payload.length;
        const headers = { 'Content-Type': 'video/x-matroska', 'Content-Length': limit - pos };
        if (mode !== 'no-validator') headers.ETag = '"v1"';
        if (useRange) headers['Content-Range'] = 'bytes ' + (pos + (mode === 'bad' ? 1 : 0)) + '-' + (limit - 1) + '/' + payload.length;
        res.writeHead(useRange ? 206 : 200, headers);
        const timer = setInterval(() => {
            const next = Math.min(pos + 16384, limit);
            res.write(payload.subarray(pos, next)); pos = next;
            if (pos === limit) { clearInterval(timer); res.end(); }
        }, 5);
        res.on('close', () => clearInterval(timer));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const open = (_task, headers, signal) => new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:' + server.address().port, { headers, signal }, resolve).on('error', reject);
    });
    const library = new DownloadLibrary(dir, open);
    return { dir, open, library, requests };
}

for (const mode of ['range', 'ignore', 'bad', 'no-validator']) {
    test('暂停后恢复原文件 · ' + mode, async t => {
        const { dir, open, library, requests } = await fixture(t, mode);
        const id = library.add(source);
        assert.equal(library.add(source), id);
        await until(() => library.list()[0].receivedBytes >= 32768);
        library.pause(id);
        await until(() => requests.length && library.list()[0].state === 'paused');
        // 磁盘中的部分文件在套接字停止后可由重新打开的客户端接管。
        await delay(35);
        const reloaded = new DownloadLibrary(dir, open);
        assert.equal(reloaded.list()[0].state, 'paused');
        reloaded.resume(id);
        await until(() => ['completed', 'failed'].includes(reloaded.list()[0].state));
        if (mode === 'no-validator') assert.equal(requests[1].range, undefined);
        else { assert.match(requests[1].range, /^bytes=[1-9]\d*-$/); assert.equal(requests[1]['if-range'], '"v1"'); }
        if (mode === 'bad') {
            assert.equal(reloaded.list()[0].state, 'failed');
            assert.throws(() => reloaded.localFile(id));
            reloaded.resume(id);
            await until(() => reloaded.list()[0].state === 'completed');
            assert.equal(requests[2].range, undefined);
            assert.deepEqual(fs.readFileSync(reloaded.localFile(id)), payload);
        } else {
            const local = reloaded.localFile(id);
            assert.deepEqual(fs.readFileSync(local), payload);
            assert.equal(new DownloadLibrary(dir, open).localFile(id), local);
            assert.equal(reloaded.find({ ...source, revision: 'v2' }), undefined);
            await reloaded.remove(id);
            assert.equal(fs.existsSync(local), false);
            assert.deepEqual(reloaded.list(), []);
        }
    });
}
test('在传输中移除任务，同时开始下一个文件', async t => {
    const { library } = await fixture(t, 'range');
    const first = library.add(source);
    const next = library.add({ ...source, media: { ...source.media, itemGuid: 'second' } });
    await until(() => library.list().some(t => t.receivedBytes > 0));
    await library.remove(first);
    await until(() => library.list()[0].state === 'completed');
    assert.deepEqual(fs.readFileSync(library.localFile(next)), payload);
});

for (const mode of ['match', 'corrupt', 'changed']) {
    test('飞牛无 HTTP 版本头时校验断点 · ' + mode, async t => {
        const { dir, library, open, requests } = await fixture(t, 'no-validator');
        const id = library.add(source);
        await until(() => library.list()[0].receivedBytes >= 32768);
        library.pause(id);
        await delay(35);
        const part = path.join(dir, id + '.mkv.part');
        const offset = fs.statSync(part).size;
        if (mode === 'corrupt') {
            const fd = fs.openSync(part, 'r+');
            try { fs.writeSync(fd, Buffer.from([255]), 0, 1, offset - 1); }
            finally { fs.closeSync(fd); }
        }
        let checks = 0;
        const reloaded = new DownloadLibrary(dir, open, async () => {
            checks++;
            if (mode === 'changed' && checks === 2) throw Error('源文件在传输中已变化');
            return true;
        });
        reloaded.resume(id);
        await until(() => ['completed', 'failed'].includes(reloaded.list()[0].state));
        assert.equal(requests[1].range, 'bytes=' + (offset - 8192) + '-' + (offset - 1));
        assert.equal(requests[2].range, mode === 'corrupt' ? undefined : 'bytes=' + offset + '-');
        assert.equal(requests[2]['if-range'], undefined);
        assert.equal(checks, 2);
        if (mode === 'changed') {
            assert.equal(reloaded.list()[0].state, 'failed');
            assert.throws(() => reloaded.localFile(id));
        } else {
            assert.deepEqual(fs.readFileSync(reloaded.localFile(id)), payload);
        }
    });
}

test('local playback supports full, open, suffix, and unsatisfiable ranges', () => {
    const { byteRange } = require('../dest/modules/downloads/byteRange');
    assert.deepEqual(byteRange(undefined, 100), { start: 0, end: 99 });
    assert.deepEqual(byteRange('bytes=5-', 100), { start: 5, end: 99 });
    assert.deepEqual(byteRange('bytes=-8', 100), { start: 92, end: 99 });
    assert.deepEqual(byteRange('bytes=20-120', 100), { start: 20, end: 99 });
    for (const range of ['bytes=100-', 'bytes=7-5', 'bytes=0-1,5-6', 'bytes=-0'])
        assert.equal(byteRange(range, 100), undefined);
});

test('更改存放位置仅影响新任务，旧断点可跨重启续传', async t => {
    const { dir, library, open } = await fixture(t, 'range');
    const { readDownloadDirectory, saveDownloadDirectory } = require('../dest/modules/downloads/storage');
    const folder = path.join(dir, '本地视频');
    fs.mkdirSync(folder);
    assert.equal(readDownloadDirectory(dir), undefined);
    const old = library.add(source);
    await until(() => library.list()[0].receivedBytes > 0);
    library.pause(old);
    saveDownloadDirectory(dir, folder);
    const id = library.add({ ...source, media: { ...source.media, itemGuid: 'next' } }, readDownloadDirectory(dir));
    await until(() => library.list()[0].state === 'completed');
    assert.equal(path.dirname(library.localFile(id)), folder);
    assert.deepEqual(fs.readFileSync(library.localFile(id)), payload);
    const reloaded = new DownloadLibrary(dir, open);
    assert.equal(reloaded.localFile(id), library.localFile(id));
    reloaded.resume(old);
    await until(() => reloaded.list().find(t => t.id === old).state === 'completed');
    assert.equal(path.dirname(reloaded.localFile(old)), dir);
    saveDownloadDirectory(dir, null);
    assert.equal(readDownloadDirectory(dir), undefined);
    const offline = folder + '-offline';
    fs.renameSync(folder, offline);
    const detached = new DownloadLibrary(dir, open);
    assert.throws(() => detached.localFile(id), /连接/);
    await assert.rejects(detached.remove(id), /文件夹/);
    assert.equal(detached.list().find(t => t.id === id).state, 'completed');
    fs.renameSync(offline, folder);
    assert.equal(path.dirname(detached.localFile(id)), folder);
    await detached.remove(id);
    assert.deepEqual(fs.readdirSync(folder), []);
    assert.ok(fs.existsSync(detached.localFile(old)));
});

test('无效的新目录不会覆盖已保存的下载偏好', t => {
    const { readDownloadDirectory, saveDownloadDirectory } = require('../dest/modules/downloads/storage');
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-storage-'));
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    saveDownloadDirectory(profile, profile);
    for (const invalid of ['relative', path.join(profile,'不存在'), path.join(profile,'download-location.json')]) {
        assert.throws(() => saveDownloadDirectory(profile, invalid), /不可写/);
        assert.equal(readDownloadDirectory(profile), profile);
    }
});
