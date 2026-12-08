import type { MediaRef } from '../../public/mediaRef';

export interface DownloadDetails {
    episode?: { series: string; seriesId: string; season: number; number: number; name: string };
    poster?: string;
    duration: number;
    position: number;
    watched: boolean;
}

export interface DownloadSource {
    details?: DownloadDetails;
    media: MediaRef;
    title: string;
    extension: string;
    size: number | null;
    revision: string;
}

export type DownloadState = 'queued' | 'downloading' | 'paused' | 'failed' | 'completed';

export interface DownloadTask extends DownloadSource {
    directory?: string;
    id: string;
    state: DownloadState;
    receivedBytes: number;
    totalBytes: number | null;
    pendingPosition?: { position: number; duration: number };
    validator?: string;
    restartRequired?: boolean;
    message?: string;
}

const extensions = new Set(['mp4', 'm4v', 'mkv', 'webm', 'avi', 'mov', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'wmv', 'flv', 'vob', 'ogv', '3gp', 'rmvb', 'asf']);

export function videoExtension(filename: string): string {
    const suffix = filename.split('.').pop()?.toLowerCase() || '';
    if (!extensions.has(suffix)) throw new Error('当前片源没有可识别的视频文件格式');
    return suffix;
}
