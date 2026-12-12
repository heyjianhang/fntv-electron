import { validState, type PlayerState, type Action } from './protocol';

export function readPlayer(video: HTMLVideoElement): PlayerState {
    return { position: video.currentTime, paused: video.paused, rate: video.playbackRate };
}

// 同步事件异步到达。只消费和远端目标一致的回调，保留紧接着发生的用户操作。
export function bindPlayer(video: HTMLVideoElement,
    send: (action: Action, state: PlayerState) => void, warn: (message: string) => void, publishing = false) {
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    let latest: PlayerState | undefined;
    let received = 0;
    const autoplay = video.autoplay;
    if (!publishing) video.autoplay = false;
    // 飞牛可能在媒体就绪后恢复个人续播点。初始化期间以房间为准，首次输入立即接管。
    let settling = 0;
    const takeControl = () => { settling = 0; };
    for (const event of ['pointerdown', 'keydown'])
        video.ownerDocument?.addEventListener(event, takeControl, { ...options, capture: true });
    let active = false;
    let target: number | undefined;

    function align(force: boolean): void {
        if (!latest || !video.readyState || lifetime.signal.aborted) return;
        const first = !active;
        if (first && video.ownerDocument) settling = performance.now() + 1500;
        active = true;
        const elapsed = (performance.now() - received) / 1000;
        const position = latest.position + (latest.paused ? 0 : elapsed * latest.rate);
        const expected = Math.min(position, video.duration || Infinity);
        if (video.playbackRate !== latest.rate) video.playbackRate = latest.rate;
        if (Math.abs(expected - video.currentTime) > (force ? 0.18 : 1.15)) {
            target = expected;
            video.currentTime = expected;
        }
        // 元数据事件发生时 paused 仍可能为 true。主动取消浏览器排队中的自动播放。
        if (latest.paused && (first || !video.paused)) video.pause();
        if (!latest.paused && video.paused && !video.ended) {
            void video.play().catch(() => {
                if (!lifetime.signal.aborted && latest && !latest.paused && video.paused) warn('点播放后继续同步');
            });
        }
    }
    function local(action: Action): void {
        if (!active || !latest || !video.readyState || lifetime.signal.aborted) return;
        const state = readPlayer(video);
        if (!validState(state)) return;
        if (action === 'seek') {
            const remote = target !== undefined && Math.abs(target - state.position) < 0.8;
            target = undefined;
            // 暂停操作已带上跳转位置。随后到达的 seeked 不应覆盖刚加入的成员发出的新跳转。
            if (remote || (state.paused && latest.paused && Math.abs(latest.position - state.position) < .05)) return;
        }
        if ((action === 'pause' || action === 'play') && (state.paused === latest.paused || video.ended)) return;
        if (action === 'rate' && state.rate === latest.rate) return;
        if (action !== 'ended' && performance.now() < settling) {
            align(true);
            return;
        }
        latest = state;
        received = performance.now();
        send(action, state);
    }
    for (const action of ['play', 'pause', 'ended'] as const)
        video.addEventListener(action, () => local(action), options);
    video.addEventListener('seeked', () => local('seek'), options);
    video.addEventListener('ratechange', () => local('rate'), options);
    video.addEventListener('loadedmetadata', () => {
        if (publishing && latest) publish(latest);
        else align(true);
    }, options);
    video.addEventListener('emptied', () => { active = false; target = undefined; }, options);
    // 自动共享使用已在播放的画面。请求往返期间可能已经续播、暂停或跳转。
    function publish(state: PlayerState): void {
        if (lifetime.signal.aborted) return;
        latest = state;
        if (!video.readyState) return;
        const actual = readPlayer(video);
        if (!validState(actual)) return;
        active = true;
        latest = actual;
        received = performance.now();
        if (actual.paused !== state.paused) send(actual.paused ? 'pause' : 'play', actual);
        else if (actual.rate !== state.rate) send('rate', actual);
        else if (Math.abs(actual.position - state.position) > 1) send('seek', actual);
    }
    return {
        publish,
        apply(state: PlayerState, force = true) {
            latest = state;
            received = performance.now();
            align(force);
        },
        close() { lifetime.abort(); if (!publishing) video.autoplay = autoplay; },
    };
}
