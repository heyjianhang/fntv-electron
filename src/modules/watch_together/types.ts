import type { MediaRef } from '../../public/mediaRef';

/** 房间最近一次确认的播放位置。位置单位与飞牛播放器一致，为秒。 */
export interface RoomPlayback {
    media: MediaRef;
    state: 'playing' | 'paused' | 'stopped';
    positionSeconds: number;
    serverTimeMs: number;
    sequence: number;
}
