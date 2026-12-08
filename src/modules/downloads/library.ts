import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { requireDownloadDirectory } from './storage';
import { transfer, type OpenMedia, type VerifyRevision } from './transfer';
import { videoExtension, type DownloadDetails, type DownloadSource, type DownloadTask } from './types';

export class DownloadLibrary {
    private readonly tasks: DownloadTask[];
    private readonly index: string;
    private active?: { id: string; controller: AbortController; done: Promise<void> };
    private deleting = new Set<string>();

    constructor(private directory: string, private open: OpenMedia, private verifyRevision?: VerifyRevision) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.index = join(directory, 'tasks.json');
        this.tasks = existsSync(this.index) ? JSON.parse(readFileSync(this.index, 'utf8')) : [];
        for (const task of this.tasks) {
            if (task.directory && !existsSync(task.directory)) {
                if (task.state === 'queued' || task.state === 'downloading') task.state = 'paused';
                continue;
            }
            const file = this.file(task);
            if (existsSync(file) && statSync(file).size === task.totalBytes) {
                task.state = 'completed';
                task.receivedBytes = statSync(file).size;
            } else if (task.state === 'completed') {
                task.state = 'failed';
                task.message = '本地文件已移动或不完整，可重新下载';
            } else if (task.state === 'downloading' || task.state === 'queued') {
                task.state = 'paused';
            }
            this.refreshBytes(task);
        }
        this.save();
    }

    private file(task: DownloadTask): string {
        if (!/^[a-f0-9-]{36}$/i.test(task.id)) throw new Error('无效的下载记录');
        return join(task.directory || this.directory, task.id + '.' + videoExtension(task.extension));
    }

    private save(): void {
        writeFileSync(this.index + '.tmp', JSON.stringify(this.tasks), { mode: 0o600 });
        renameSync(this.index + '.tmp', this.index);
    }

    private refreshBytes(task: DownloadTask): void {
        if (task.state === 'completed' || (task.directory && !existsSync(task.directory))) return;
        const part = this.file(task) + '.part';
        task.receivedBytes = existsSync(part) ? statSync(part).size : 0;
    }

    list(): DownloadTask[] { return this.tasks.map(task => ({ ...task })); }

    updateDetails(id: string, details: DownloadDetails): void {
        const task = this.get(id);
        if (JSON.stringify(task.details) === JSON.stringify(details)) return;
        task.details = details;
        this.save();
    }

    savePosition(id: string, position: number, duration: number): void {
        const task = this.get(id);
        if (task.state !== 'completed' || !Number.isFinite(position) || !Number.isFinite(duration) ||
            duration <= 0 || position < 0 || position > duration + 1) return;
        task.pendingPosition = { position: Math.floor(Math.min(position, duration)), duration: Math.floor(duration) };
        task.details = { ...task.details, duration: task.pendingPosition.duration, position: task.pendingPosition.position,
            watched: task.details?.watched || position >= duration - 1 };
        this.save();
    }

    acknowledgePosition(id: string, checkpoint: DownloadTask['pendingPosition']): void {
        const task = this.tasks.find(t => t.id === id);
        if (!task || task.pendingPosition !== checkpoint) return;
        delete task.pendingPosition;
        this.save();
    }

    coverFile(id: string): string {
        const task = this.get(id);
        return join(this.directory, basename(this.file(task)) + '.cover');
    }

    private get(id: string): DownloadTask {
        const task = this.tasks.find(t => t.id === id);
        if (!task || this.deleting.has(id)) throw new Error('下载任务不存在');
        return task;
    }

    localFile(id: string): string {
        const task = this.get(id);
        if (task.directory && !existsSync(task.directory)) throw new Error('请先连接此下载所在的磁盘');
        const file = this.file(task);
        if (task.state !== 'completed') throw new Error('请等待下载完成');
        if (!existsSync(file) || statSync(file).size !== task.totalBytes) {
            task.state = 'failed';
            task.message = '本地文件已移动或不完整，可重新下载';
            this.refreshBytes(task);
            this.save();
            throw new Error(task.message);
        }
        return file;
    }

    find(source: DownloadSource): DownloadTask | undefined {
        return this.tasks.find(t => t.media.itemGuid === source.media.itemGuid && t.media.mediaGuid === source.media.mediaGuid &&
            t.media.serverId === source.media.serverId && t.revision === source.revision && t.size === source.size && !this.deleting.has(t.id));
    }

    add(source: DownloadSource, directory?: string): string {
        const existing = this.find(source);
        if (existing) return existing.id;
        if (directory) requireDownloadDirectory(directory);
        const task: DownloadTask = { ...source, directory, extension: videoExtension(source.extension), id: randomUUID(),
            state: 'queued', receivedBytes: 0, totalBytes: source.size };
        this.tasks.unshift(task);
        this.save();
        this.pump();
        return task.id;
    }

    pause(id: string): void {
        const task = this.get(id);
        if (task.state !== 'downloading' && task.state !== 'queued') return;
        task.state = 'paused';
        if (this.active?.id === id) this.active.controller.abort();
        this.save();
    }

    resume(id: string): void {
        const task = this.get(id);
        if (task.state !== 'paused' && task.state !== 'failed') return;
        if (task.directory) requireDownloadDirectory(task.directory);
        task.state = 'queued';
        delete task.message;
        this.save();
        this.pump();
    }

    async remove(id: string): Promise<void> {
        const task = this.get(id);
        if (task.directory) requireDownloadDirectory(task.directory);
        const cover = this.coverFile(id);
        this.deleting.add(id);
        try {
            if (this.active?.id === id) {
                this.active.controller.abort();
                await this.active.done;
            }
            const file = this.file(task);
            rmSync(file + '.part', { force: true });
            rmSync(cover, { force: true });
            rmSync(file, { force: true });
            this.tasks.splice(this.tasks.indexOf(task), 1);
            this.save();
        } finally {
            this.deleting.delete(id);
        }
    }

    pauseAll(): void {
        for (const task of this.tasks) {
            if (!this.deleting.has(task.id)) this.pause(task.id);
        }
    }

    private pump(): void {
        if (this.active) return;
        const task = [...this.tasks].reverse().find(t => t.state === 'queued' && !this.deleting.has(t.id));
        if (!task) return;
        const file = this.file(task);
        const controller = new AbortController();
        task.state = 'downloading';
        const done = transfer(task, file + '.part', this.open, controller.signal, () => this.save(), this.verifyRevision)
            .then(() => {
                if (controller.signal.aborted) return;
                renameSync(file + '.part', file);
                task.state = 'completed';
            })
            .catch((error: Error) => {
                if (!controller.signal.aborted) {
                    task.state = 'failed';
                    task.message = error.message;
                }
            }).finally(() => {
                this.refreshBytes(task);
                this.active = undefined;
                this.save();
                this.pump();
            });
        this.active = { id: task.id, controller, done };
    }
}
