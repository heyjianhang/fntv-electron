import { ipcRenderer } from 'electron';
import { bindPlayer } from '../modules/watch_together/player';
import type { Action, Member, PlayerState, Snapshot } from '../modules/watch_together/protocol';

export function roomError(error: unknown): string {
    return String(error instanceof Error ? error.message : error).split('Error: ').pop() || '一起看连接失败';
}

const verbs = {
    join: '加入了房间', leave: '离开了房间', play: '继续播放', pause: '暂停了播放',
    ended: '播放结束', seek: '快进了', rewind: '快退了', rate: '调整了倍速',
};

export function followRoom(initial: Snapshot, update: (value?: Snapshot) => void,
    notify: (text: string, actor?: Member) => void, publishing = false) {
    let latest = initial;
    let current: HTMLVideoElement | undefined;
    let binding: ReturnType<typeof bindPlayer> | undefined;
    let pending = 0;
    let deferredRemote = false;
    let closed = false;
    let reconnecting = false;

    function stop() {
        closed = true;
        binding?.close();
    }
    function accept(next: Snapshot) {
        if (closed || next.version < latest.version) return;
        const events = next.events.filter(e => e.version > latest.version);
        latest = next;
        for (const { actor, action } of events) {
            if (actor.id !== next.id && Object.hasOwn(verbs, action)) notify(verbs[action], actor);
        }
        if (events.some(e => e.action === 'join' || e.action === 'leave')) update(next);
        // 控制回执与长轮询可能交错返回，不能用较早的回执覆盖本机刚发出的操作。
        const lastControl = events.filter(e => e.action !== 'join' && e.action !== 'leave').at(-1);
        if (lastControl) deferredRemote = lastControl.actor.id !== next.id;
        if (!pending && binding) {
            // 单人共享保留飞牛的续播点。有人刚加入时，以当前画面校正其起播位置。
            if (publishing && !deferredRemote && (next.members.length === 1 || events.some(e => e.action === 'join'))) {
                if (!events.length || events.some(e => e.action === 'join')) binding.publish(next);
            } else binding.apply(next, reconnecting || deferredRemote);
            deferredRemote = false;
        }
        if (reconnecting) notify('已恢复同步');
        reconnecting = false;
    }
    function failed(error: unknown) {
        if (closed) return;
        const message = roomError(error);
        if (/过期|已离开|不存在|无效|已结束/.test(message)) {
            stop();
            update();
            notify(message);
            void ipcRenderer.invoke('room:close', initial.id).catch(() => {});
        } else if (!reconnecting) {
            reconnecting = true;
            notify('连接中断，正在重连…');
        }
    }
    async function control(action: Action, state: PlayerState) {
        pending++;
        let result: Snapshot;
        try {
            result = await ipcRenderer.invoke('room:control', initial.id, action, state);
        } catch (error) {
            failed(error);
            return;
        } finally { pending--; }
        // 远端较新的操作可能先于本地回执到达，等最后一个在途操作完成再应用。
        accept(result.version < latest.version ? latest : result);
    }
    async function poll() {
        while (!closed) {
            try {
                const value: Snapshot | null = await ipcRenderer.invoke('room:watch', initial.id, latest.version);
                if (!value) {
                    if (!closed) { stop(); update(); }
                    return;
                }
                accept(value);
            } catch (error) {
                failed(error);
                if (!closed) await new Promise(resolve => setTimeout(resolve, 1200));
            }
        }
    }
    function attach() {
        if (closed || current?.isConnected) return;
        binding?.close();
        current = document.querySelector('video') || undefined;
        if (current) {
            binding = bindPlayer(current, control, notify, publishing);
            if (publishing) binding.publish(latest);
            else binding.apply(latest);
        }
    }

    update(initial);
    attach();
    void poll();
    return { stop, attach };
}
