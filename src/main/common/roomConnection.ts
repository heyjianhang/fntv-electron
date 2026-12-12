import { safeStorage } from 'electron';
import { readRoomConnection, saveRoomAddress } from '../../modules/watch_together/profileStore';

export function roomKey(dir: string, server: string, address: string): string {
    const saved = readRoomConnection(dir, server);
    if (!saved.encrypted || saved.address !== address) return '';
    try {
        const stored = JSON.parse(safeStorage.decryptString(Buffer.from(saved.encrypted, 'base64')));
        if (stored.address !== address || stored.server !== server || typeof stored.key !== 'string')
            throw new Error();
        return stored.key;
    } catch { throw new Error('连接密钥已失效，请重新导入配置'); }
}

export function saveConnection(dir: string, server: string, address: string, key: string) {
    if (key && (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')))
        throw new Error('系统安全存储不可用，无法保存连接密钥');
    const encrypted = key ? safeStorage.encryptString(JSON.stringify({server,address,key})).toString('base64') : '';
    saveRoomAddress(dir, server, address, encrypted);
}
