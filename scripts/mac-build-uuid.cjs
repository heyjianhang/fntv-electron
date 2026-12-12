// electron-builder 在 afterPack 之后签名。此时各个 .app 已有最终的 Bundle ID。
// macOS 本地网络权限会使用主程序的 LC_UUID，不能沿用其他 Electron 应用的值。
const { execFileSync } = require('node:child_process');
const { readFileSync, readdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { version: electronVersion } = require('electron/package.json');
const { build } = require('../package.json');

const cpuTypes = new Map([[0x0100000c, 'arm64'], [0x01000007, 'x64']]);
const LC_UUID = 0x1b;

// 两个 DMG 各自打包一种架构。遇到通用程序或损坏的加载命令时中止构建。
function uuidOffset(data) {
    if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf || data.readUInt32LE(12) !== 2) {
        throw new Error('需要单架构的 64 位 Mach-O 可执行文件');
    }
    const arch = cpuTypes.get(data.readUInt32LE(4));
    if (!arch) throw new Error('不支持的 Mac 架构');
    const count = data.readUInt32LE(16);
    const end = 32 + data.readUInt32LE(20);
    if (end > data.length) throw new Error('Mach-O 加载命令不完整');
    let cursor = 32;
    let offset;
    for (let i = 0; i < count; i++) {
        if (cursor + 8 > end) throw new Error('Mach-O 加载命令越界');
        const cmd = data.readUInt32LE(cursor);
        const size = data.readUInt32LE(cursor + 4);
        if (size < 8 || size % 8 || cursor + size > end) throw new Error('Mach-O 加载命令长度异常');
        if (cmd === LC_UUID) {
            if (offset !== undefined || size !== 24) throw new Error('LC_UUID 重复或长度错误');
            offset = cursor + 8;
        }
        cursor += size;
    }
    if (cursor !== end || offset === undefined) throw new Error('Mach-O 缺少有效的 LC_UUID');
    return { arch, offset };
}

// 同一应用在相同 Electron 版本和 CPU 上重复构建可复现，避免随机更换身份。
async function buildUuid(bundleId, arch) {
    const { v5 } = await import('uuid');
    return v5(`electron:${electronVersion}/${arch}/${bundleId}`, v5.URL);
}

async function processBundles(app, verifyArch) {
    const frameworks = path.join(app, 'Contents', 'Frameworks');
    const helpers = readdirSync(frameworks)
        .filter(name => name.endsWith('.app'))
        .map(name => path.join(frameworks, name));
    if (!helpers.length) throw new Error('未找到 Electron 辅助程序');
    const ids = new Set();
    for (const bundle of [app, ...helpers]) {
        const contents = path.join(bundle, 'Contents');
        const info = JSON.parse(execFileSync('/usr/bin/plutil', [
            '-convert', 'json', '-o', '-', path.join(contents, 'Info.plist'),
        ], { encoding: 'utf8' }));
        const id = info.CFBundleIdentifier;
        const valid = bundle === app ? id === build.appId : id?.startsWith(build.appId + '.helper');
        if (!valid || ids.has(id)) throw new Error('应用标识错误或重复 ' + id);
        ids.add(id);
        const file = path.join(contents, 'MacOS', info.CFBundleExecutable);
        const data = readFileSync(file);
        const { arch, offset } = uuidOffset(data);
        const uuid = await buildUuid(id, arch);
        if (verifyArch) {
            // 用系统工具独立核验已签名的安装包，不对挂载卷进行写入。
            const report = execFileSync('/usr/bin/dwarfdump', ['--uuid', file], { encoding: 'utf8' });
            const cpu = arch === 'x64' ? 'x86_64' : 'arm64';
            if (arch !== verifyArch || !report.toLowerCase().startsWith(`uuid: ${uuid} (${cpu})`)) {
                throw new Error('安装包架构或 UUID 不匹配 ' + file);
            }
        } else {
            Buffer.from(uuid.replaceAll('-', ''), 'hex').copy(data, offset);
            writeFileSync(file, data);
        }
        console.log(arch, id, uuid);
    }
}

module.exports = async function afterPack(context) {
    if (context.electronPlatformName !== 'darwin') return;
    await processBundles(path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app'));
};
module.exports.uuidOffset = uuidOffset;
module.exports.buildUuid = buildUuid;

if (require.main === module) {
    const [, , app, arch] = process.argv;
    if (!app || !['arm64', 'x64'].includes(arch)) throw new Error('核验需要应用路径和 arm64 或 x64');
    processBundles(app, arch).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
