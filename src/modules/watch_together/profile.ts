export const avatars = [
    { id: 'fox', name: '狐狸', face: '🦊', color: '#984f32' },
    { id: 'panda', name: '熊猫', face: '🐼', color: '#54796d' },
    { id: 'cat', name: '小猫', face: '🐱', color: '#956936' },
    { id: 'penguin', name: '企鹅', face: '🐧', color: '#4a688d' },
    { id: 'koala', name: '考拉', face: '🐨', color: '#746089' },
    { id: 'frog', name: '青蛙', face: '🐸', color: '#5c7946' },
] as const;

export type AvatarId = 'initial' | typeof avatars[number]['id'];
export type AvatarPhoto = `data:image/jpeg;base64,${string}`;
export function isAvatarPhoto(value: unknown): value is AvatarPhoto {
    return typeof value === 'string' && value.length <= 16384 &&
        /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value);
}
export interface RoomProfile { nickname: string; avatar: AvatarId | AvatarPhoto }
export interface ProfileSettings {
    scope: string;
    username: string;
    profile: RoomProfile;
}

export function defaultProfile(): RoomProfile {
    return { nickname: '', avatar: 'initial' };
}

export function validateProfile(input: unknown): RoomProfile {
    if (!input || typeof input !== 'object' || !('nickname' in input) || typeof input.nickname !== 'string' ||
        !('avatar' in input) || (input.avatar !== 'initial' && !isAvatarPhoto(input.avatar) && !avatars.some(a => a.id === input.avatar)))
        throw new Error('房间资料无效');
    const nickname = input.nickname.trim();
    if (Array.from(nickname).length > 24 || /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(nickname))
        throw new Error('昵称最多 24 个字符，且须为单行文字');
    return { nickname, avatar: input.avatar as RoomProfile['avatar'] };
}

export function memberProfile(settings: ProfileSettings): RoomProfile {
    return { nickname: settings.profile.nickname || settings.username, avatar: settings.profile.avatar };
}
