const test = require('node:test');
const assert = require('node:assert/strict');
const afterPack = require('../scripts/mac-build-uuid.cjs');
const { buildUuid, uuidOffset } = afterPack;

// 最小的 64 位 Mach-O，包含一个普通加载命令和一个 LC_UUID。
function makeExecutable(cpu = 0x0100000c) {
    const data = Buffer.alloc(72);
    data.writeUInt32LE(0xfeedfacf, 0);
    data.writeUInt32LE(cpu, 4);
    data.writeUInt32LE(2, 12);
    data.writeUInt32LE(2, 16);
    data.writeUInt32LE(40, 20);
    data.writeUInt32LE(0x24, 32);
    data.writeUInt32LE(16, 36);
    data.writeUInt32LE(0x1b, 48);
    data.writeUInt32LE(24, 52);
    return data;
}

test('macOS 打包在签名前处理主程序，其他平台跳过', async () => {
    assert.equal(require('../package.json').build.afterPack, './scripts/mac-build-uuid.cjs');
    await afterPack({ electronPlatformName: 'win32' });
    await afterPack({ electronPlatformName: 'linux' });
});

test('定位 Apple 芯片和 Intel 单架构程序的 UUID', () => {
    assert.deepEqual(uuidOffset(makeExecutable()), { offset: 56, arch: 'arm64' });
    assert.deepEqual(uuidOffset(makeExecutable(0x01000007)), { offset: 56, arch: 'x64' });
});

test('UUID 按应用、辅助进程和架构隔离，重复打包结果一致', async () => {
    const id = require('../package.json').build.appId;
    const main = await buildUuid(id, 'arm64');
    assert.equal(main, await buildUuid(id, 'arm64'));
    assert.notEqual(main, '4c4c44f6-5555-3144-a1ad-de7ff7486ae5');
    assert.notEqual(main, await buildUuid(id, 'x64'));
    assert.notEqual(main, await buildUuid(id + '.helper', 'arm64'));
    assert.notEqual(main, await buildUuid('com.qiaokes.fntv', 'arm64'));
});

test('拒绝截断、架构错误、命令越界、缺失或重复 UUID 的文件', () => {
    assert.throws(() => uuidOffset(makeExecutable().subarray(0, 70)));
    assert.throws(() => uuidOffset(makeExecutable(7)));
    for (const [index, value] of [[0, 0], [12, 6], [36, 0], [36, 128], [48, 0x24], [52, 16]]) {
        const invalid = makeExecutable();
        invalid.writeUInt32LE(value, index);
        assert.throws(() => uuidOffset(invalid));
    }
    const duplicate = Buffer.concat([makeExecutable(), makeExecutable().subarray(48)]);
    duplicate.writeUInt32LE(3, 16);
    duplicate.writeUInt32LE(64, 20);
    assert.throws(() => uuidOffset(duplicate));
});
