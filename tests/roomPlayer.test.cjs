const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bindPlayer } = require('../dest/modules/watch_together/player');

class Video extends EventTarget {
    currentTime = 0;
    paused = true;
    playbackRate = 1;
    duration = 600;
    readyState = 4;
    play() { this.paused = false; this.dispatchEvent(new Event('play')); return Promise.resolve(); }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
    seek(to) { this.currentTime = to; this.dispatchEvent(new Event('seeked')); }
}

test('本地与在线播放器跟随同一时间轴，收到别人的操作不回传，返回后停止发送', async () => {
    const actions = [];
    const video = new Video();
    const player = bindPlayer(video, (action, state) => actions.push([action, state.position]), assert.fail);
    player.apply({ position: 41, rate: 1, paused: false });
    video.dispatchEvent(new Event('seeked'));
    assert.ok(Math.abs(video.currentTime - 41) < 0.05);
    assert.equal(video.paused, false);
    player.apply({ position: 90, paused: true, rate: 1.5 });
    video.dispatchEvent(new Event('ratechange'));
    video.dispatchEvent(new Event('seeked'));
    assert.deepEqual(actions, []);
    assert.equal(video.paused, true);
    assert.equal(video.playbackRate, 1.5);
    await video.play();
    video.seek(110);
    video.pause();
    assert.deepEqual(actions, [['play',90],['seek',110],['pause',110]]);
    player.close();
    video.seek(150);
    assert.equal(actions.length, 3);
});

test('播放器加载完成后才跟进房间，细微漂移不抖动，明显漂移会校正', () => {
    const video = new Video();
    video.readyState = 0;
    const player = bindPlayer(video, assert.fail, assert.fail);
    player.apply({position: 102, paused: true, rate: 1});
    assert.equal(video.currentTime, 0);
    video.readyState = 4;
    video.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(video.currentTime, 102);
    player.apply({position: 102.1, paused: true, rate: 1});
    assert.equal(video.currentTime, 102);
    player.apply({position: 128, paused: true, rate: 1});
    assert.equal(video.currentTime, 128);
    player.close();
});

test('播放器延迟恢复个人进度时保留房间暂停点，用户主动播放仍可控播', async () => {
    const video = new Video();
    video.ownerDocument = new EventTarget();
    video.autoplay = true;
    const actions = [];
    const player = bindPlayer(video, a => actions.push(a), assert.fail);
    player.apply({position: 30, paused: true, rate: 1});
    video.seek(170);
    await video.play();
    assert.equal(video.currentTime, 30);
    assert.equal(video.paused, true);
    assert.equal(video.autoplay, false);
    assert.deepEqual(actions, []);
    video.ownerDocument.dispatchEvent(new Event('pointerdown'));
    await video.play();
    assert.deepEqual(actions, ['play']);
    player.close();
    assert.equal(video.autoplay, true);
});

test('共享普通播放时以本机进度为准，不抢续播点、不干扰自动播放', async()=>{
    const video=new Video(), actions=[];
    video.ownerDocument=new EventTarget();
    video.autoplay=true;
    video.currentTime=52;
    video.paused=false;
    const player=bindPlayer(video,(action,state)=>actions.push([action,state.position]),assert.fail,true);
    player.publish({position:4,paused:true,rate:1});
    assert.equal(video.autoplay,true);
    assert.equal(video.currentTime,52);
    assert.equal(video.paused,false);
    assert.equal(actions.at(-1)[1],52);
    video.seek(107);
    assert.deepEqual(actions.at(-1),['seek',107]);
    player.apply({position:62,paused:true,rate:1});
    assert.equal(video.currentTime,62);
    assert.equal(video.paused,true);
    player.close();
});

test('暂停已上报同一位置时，迟到的 seeked 不会重复覆盖好友的跳转', async () => {
    const video = new Video();
    const actions = [];
    await video.play();
    const player = bindPlayer(video, action => actions.push(action), assert.fail, true);
    player.publish({ position:0, paused:false, rate:1 });
    video.currentTime = 24;
    video.pause();
    video.dispatchEvent(new Event('seeked'));
    assert.deepEqual(actions,['pause']);
    player.apply({position:13, paused:true, rate:1});
    video.dispatchEvent(new Event('seeked'));
    assert.equal(video.currentTime,13);
    assert.deepEqual(actions,['pause']);
    player.close();
});
