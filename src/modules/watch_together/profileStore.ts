import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultProfile, validateProfile, type ProfileSettings } from './profile';

interface Account { serverId: string; accountId: string }

export function profileScope(account: Account): string {
    return createHash('sha256').update(JSON.stringify([account.serverId.replace(/\/+$/, ''), account.accountId])).digest('hex');
}

export function readProfile(userData: string, account: Account): ProfileSettings {
    const scope = profileScope(account);
    let profile = defaultProfile();
    try {
        const content = readFileSync(join(userData, 'room-profiles', scope + '.json'), 'utf8');
        profile = validateProfile(JSON.parse(content));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return { scope, username: account.accountId, profile };
}

export function saveProfile(userData: string, account: Account, scope: string, value: unknown): ProfileSettings {
    if (scope !== profileScope(account)) throw new Error('影视账号已切换，请重新打开资料');
    const profile = validateProfile(value);
    const folder = join(userData, 'room-profiles');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, scope + '.json');
    const temp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify(profile), { mode: 0o600 });
    renameSync(temp, file);
    return { scope, username: account.accountId, profile };
}

function addressFile(userData: string, serverId: string): string {
    const nas = createHash('sha256').update(serverId.replace(/\/+$/, '')).digest('hex');
    return join(userData, 'room-profiles', nas + '.address');
}

export function readRoomAddress(userData: string, serverId: string): string {
    try { return readFileSync(addressFile(userData, serverId), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
}

export function saveRoomAddress(userData: string, serverId: string, address: string): void {
    const file = addressFile(userData, serverId);
    mkdirSync(join(userData, 'room-profiles'), { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, address, { mode: 0o600 });
    renameSync(temp, file);
}
