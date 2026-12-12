import { app, type IpcMainInvokeEvent } from 'electron';
import { getMainWindow } from '../../common/mainwin';
import { activeAccount } from '../../common/downloads';
import { roomKey, saveConnection } from '../../common/roomConnection';
import { profileScope, readProfile, saveProfile, readRoomConnection } from '../../../modules/watch_together/profileStore';
import { normalizeRoomAddress, roomServiceVersion } from '../../../modules/watch_together/health';
import { registerHandler } from '../core/ipcHandler';

function profileAccount(event: IpcMainInvokeEvent) {
    const account = activeAccount();
    const frame = event.senderFrame;
    if (!frame || event.sender !== getMainWindow().webContents || frame !== event.sender.mainFrame)
        throw new Error('请在影视客户端中操作');
    const url = new URL(frame.url);
    if (url.origin !== new URL(account.serverId).origin || !/^\/v\/settings(?:\/|$)/.test(url.pathname) || url.hash !== '#fntv-room-settings')
        throw new Error('请在当前影视账号设置中操作');
    return account;
}

export function init(): void {
    registerHandler('room:read-profile', (event: IpcMainInvokeEvent) => {
        const account = profileAccount(event);
        const dir = app.getPath('userData');
        const { address, encrypted } = readRoomConnection(dir, account.serverId);
        return { ...readProfile(dir, account), address, hasKey: Boolean(encrypted) };
    }, { useHandle: true });
    registerHandler('room:address', async (event: IpcMainInvokeEvent, scope: string, input: string, save: boolean, supplied?: string) => {
        const verifyAccount = () => {
            const account = profileAccount(event);
            if (profileScope(account) !== scope) throw new Error('账号已切换，请重新打开设置');
            return account;
        };
        const {serverId} = verifyAccount();
        const dir = app.getPath('userData');
        const address = input === '' ? '' : normalizeRoomAddress(input);
        const key = address ? supplied ?? roomKey(dir,serverId,address) : '';
        const version = address ? await roomServiceVersion(address, key) : '';
        verifyAccount();
        if (save === true) saveConnection(dir,serverId,address,key);
        return { address, version, hasKey: Boolean(key) };
    }, { useHandle: true });
    registerHandler('room:save-profile', (event: IpcMainInvokeEvent, scope: string, profile: unknown) =>
        saveProfile(app.getPath('userData'), profileAccount(event), scope, profile), { useHandle: true });
}
