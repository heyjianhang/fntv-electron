import type { AvatarId } from './profile';

export interface PlayerState { position: number; paused: boolean; rate: number }
export interface MediaRef { item: string; media: string }
export interface RoomMovie extends PlayerState, MediaRef { title: string }
export interface Member { id: string; nickname: string; avatar: AvatarId | 'photo' }
export interface Listing { code: string; title: string; members: Member[] }
export type Action = 'play' | 'pause' | 'seek' | 'rate' | 'ended';
export interface Activity { version: number; actor: Member; action: Action | 'join' | 'leave' | 'rewind'; position: number }
export interface Snapshot extends PlayerState {
    code: string;
    version: number;
    members: Member[];
    events: Activity[];
    private: boolean;
    id: string;
}
export function validId(input: unknown): input is string {
    return typeof input === 'string' && /^[\w-]{1,128}$/.test(input);
}
export function inviteCode(input: string): string {
    const code = input.trim().replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-Z2-7]{13}$/.test(code)) throw new Error('请输入完整的 13 位邀请码');
    return code;
}
export function validState(state: PlayerState): boolean {
    return Boolean(state && typeof state.paused === 'boolean' && Number.isFinite(state.position)
        && state.position >= 0 && state.position <= 604800 && Number.isFinite(state.rate)
        && state.rate >= 0.1 && state.rate <= 8);
}
