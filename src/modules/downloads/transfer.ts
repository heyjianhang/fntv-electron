import { closeSync, createWriteStream, existsSync, openSync, readSync, statSync, truncateSync } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage } from 'node:http';
import type { DownloadTask } from './types';

export type OpenMedia = (task: DownloadTask, headers: Record<string, string>, signal: AbortSignal) => Promise<IncomingMessage>;
export type VerifyRevision = (task: DownloadTask) => Promise<boolean>;

// 部分飞牛版本只在媒体元数据中提供修改时间。续传前额外比对断点前的原始字节。
async function matchesPartialTail(task: DownloadTask, part: string, offset: number, open: OpenMedia, signal: AbortSignal): Promise<boolean> {
    const start = Math.max(0, offset - 8192);
    const end = offset - 1;
    const res = await open(task, { Range: 'bytes=' + start + '-' + end }, signal);
    try {
        if (res.statusCode !== 206 || res.headers['content-range'] !== 'bytes ' + start + '-' + end + '/' + task.size) return false;
        const expected = Buffer.alloc(offset - start);
        const fd = openSync(part, 'r');
        try {
            if (readSync(fd, expected, 0, expected.length, start) !== expected.length) return false;
        } finally { closeSync(fd); }
        let pos = 0;
        for await (const chunk of res) {
            if (!expected.subarray(pos, pos + chunk.length).equals(chunk)) return false;
            pos += chunk.length;
        }
        return res.complete && pos === expected.length;
    } finally { res.destroy(); }
}

function version(response: IncomingMessage): string | undefined {
    const etag = response.headers.etag;
    if (etag && /^"[^"]*"$/.test(etag)) return etag;
    const modified = response.headers['last-modified'];
    return modified && Number.isFinite(Date.parse(modified)) ? modified : undefined;
}

export async function transfer(task: DownloadTask, part: string, open: OpenMedia,
    signal: AbortSignal, save: () => void, verifyRevision?: VerifyRevision): Promise<void> {
    let offset = !task.restartRequired && existsSync(part) ? statSync(part).size : 0;
    const verifyAfter = offset > 0 && !task.validator && !!verifyRevision && await verifyRevision(task);
    if (offset && !task.validator && !(verifyAfter && await matchesPartialTail(task, part, offset, open, signal))) offset = 0;
    const headers: Record<string, string> = {};
    if (offset) {
        headers.Range = 'bytes=' + offset + '-';
        if (task.validator) headers['If-Range'] = task.validator;
    }
    let response = await open(task, headers, signal);
    // 已下载到末尾、源被替换或服务端范围失效时，重新请求完整文件。
    if (offset && response.statusCode === 416) {
        response.destroy();
        response = await open(task, {}, signal);
        offset = 0;
    }
    try {
        signal.throwIfAborted();
        const { statusCode, headers: h } = response;
        if (statusCode !== 200 && statusCode !== 206) throw new Error('获取原文件失败（HTTP ' + statusCode + '）');
        if (/text\/|json|mpegurl|dash\+xml/i.test(String(h['content-type'] || '')) ||
            (h['content-encoding'] && h['content-encoding'] !== 'identity')) throw new Error('服务器返回的内容不是原始视频文件');
        const length = h['content-length'] === undefined ? null : Number(h['content-length']);
        const tag = version(response);
        let total = length ?? task.size;
        if (statusCode === 206) {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range'] || '');
            if (!range || Number(range[1]) !== offset || Number(range[2]) + 1 !== Number(range[3]) ||
                Number(range[3]) <= offset || (length !== null && length !== Number(range[3]) - offset) ||
                (offset > 0 && task.validator && tag !== task.validator)) {
                delete task.validator;
                task.restartRequired = true;
                save();
                throw new Error('续传范围或版本不匹配，重试将从头下载');
            }
            total = Number(range[3]);
        } else {
            offset = 0;
        }
        if (total !== null && (!Number.isSafeInteger(total) || total <= 0 ||
            (task.size !== null && total !== task.size))) throw new Error('原文件大小已变化，请移除任务后重新下载');
        if (!offset && existsSync(part)) truncateSync(part, 0);
        delete task.restartRequired;
        task.validator = tag;
        task.totalBytes = total;
        task.receivedBytes = offset;
        save();
        const counter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                task.receivedBytes += chunk.length;
                if (total !== null && task.receivedBytes > total) return done(new Error('收到的数据超过原文件大小'));
                done(null, chunk);
            },
        });
        await pipeline(response, counter, createWriteStream(part, { flags: offset ? 'a' : 'w', mode: 0o600 }), { signal });
        if (!response.complete || !task.receivedBytes || (total !== null && task.receivedBytes !== total))
            throw new Error('文件传输中断，可继续下载');
        if (verifyAfter && verifyRevision && !await verifyRevision(task)) throw new Error('源文件版本无法确认，请重新下载');
        task.totalBytes = task.receivedBytes;
    } finally {
        response.destroy();
    }
}
