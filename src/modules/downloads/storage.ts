import { accessSync, constants, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function requireDownloadDirectory(directory: string): void {
    try {
        if (!isAbsolute(directory) || !statSync(directory).isDirectory()) throw new Error();
        accessSync(directory, constants.W_OK);
    } catch {
        throw new Error('下载文件夹不可写或未连接，请检查磁盘和文件夹权限');
    }
}

// 此偏好属于当前桌面客户端，默认目录仍由各自的影视账户管理。
export function readDownloadDirectory(userData: string): string | undefined {
    let json: string;
    try { json = readFileSync(join(userData, 'download-location.json'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const { directory } = JSON.parse(json);
    if (directory === null) return;
    if (typeof directory !== 'string' || !isAbsolute(directory)) throw new Error('下载位置记录无效');
    return directory;
}

export function saveDownloadDirectory(userData: string, directory: string | null): void {
    if (directory !== null) requireDownloadDirectory(directory);
    const file = join(userData, 'download-location.json');
    writeFileSync(file + '.tmp', JSON.stringify({ directory }), { mode: 0o600 });
    renameSync(file + '.tmp', file);
}
