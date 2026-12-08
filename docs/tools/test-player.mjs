/* Run with: node docs/tools/test-player.mjs */
import assert from "node:assert/strict";
import { Player, RepeatMode } from "../assets/js/player.js";

const storage = new Map();
globalThis.localStorage = { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
globalThis.addEventListener = () => {};
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
globalThis.Audio = class extends EventTarget {
  constructor() { super(); this.paused = true; this.ended = false; this.currentTime = 0; this.duration = 180; this.attrs = new Map(); }
  setAttribute(k, v) { this.attrs.set(k, v); }
  getAttribute(k) { return this.attrs.get(k); }
  async play() { this.paused = false; this.dispatchEvent(new Event("play")); }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
};
const catalog = ["a1", "a2", "a3", "b1", "b2"].map((id) => ({ id, title: id, albumId: id[0], src: `${id}.mp3`, duration: 180 }));
function make() { const p = new Player(); p.setCatalog(catalog); return p; }

storage.clear();
const p = make();
await p.playTrack("a1");
assert.deepEqual(p.order, ["a1", "a2", "a3"]);
assert.deepEqual(p.upcoming().map((x) => x.track.id), ["a2", "a3"]);
p.addToQueue("b1"); p.addToQueue("b1");
await p.next();
assert.equal(p.currentId, "b1");
assert.deepEqual(p.queue, ["b1"], "consuming a queue entry preserves duplicates");
assert.equal(p.pos, 0, "queued playback does not advance the album");
await p.next(); await p.next();
assert.equal(p.currentId, "a2", "return to the original album after queued tracks");
await p.prev();
assert.equal(p.currentId, "b1", "previous follows actual listening history");
await p.next();
assert.equal(p.currentId, "a2");
await p.next(); await p.next();
assert.equal(p.currentId, "a3");
assert.equal(p.playing, false, "stop at the album boundary");
p.repeat = RepeatMode.ALL;
await p.next();
assert.equal(p.currentId, "a1", "repeat all stays within the album");
p.repeat = RepeatMode.ONE;
p.audio.currentTime = 120;
await p.next(true);
assert.equal(p.currentId, "a1"); assert.equal(p.audio.currentTime, 0);
await p.next(); assert.equal(p.currentId, "a2", "manual next skips repeat-one");
p.seekTo(400); assert.equal(p.audio.currentTime, 180);
p.seekTo(-20); assert.equal(p.audio.currentTime, 0);
p.setVolume(.5); p.toggleMute(); assert.equal(p.audio.muted, true);
p.setVolume(.8); assert.equal(p.audio.muted, false);
await p.playTrack("a2", { contextIds: ["a1", "a2", "a3", "b1"] });
p.toggleShuffle();
assert.equal(p.order[0], "a2");
assert.equal(new Set(p.order).size, 4);
assert.equal(p.upcoming().filter((x) => !x.queued).length, 3);
p.toggleShuffle();
assert.deepEqual(p.order, ["a1", "a2", "a3", "b1"]);
assert.equal(p.pos, 1);
p.clearQueue(); p.addToQueue("b2"); p.addToQueue("b2"); p.removeFromQueue(1);
assert.deepEqual(p.queue, ["b2"]);
p.audio.currentTime = 73; p.pause();
const restored = make();
await restored.restore("a1");
restored.audio.dispatchEvent(new Event("loadedmetadata"));
assert.equal(restored.currentId, "a2");
assert.equal(restored.audio.currentTime, 73);
assert.deepEqual(restored.queue, ["b2"]);
assert.deepEqual(restored.context, ["a1", "a2", "a3", "b1"]);
assert.equal(restored.playing, false, "restoration never autoplays");
assert.equal(restored.volume, .8);
storage.clear();
const switching = make();
await switching.playTrack('a2');
await switching.playTrack('b1');
await switching.prev();
assert.equal(switching.currentId, 'a2');
assert.deepEqual(switching.context, ['a1', 'a2', 'a3'], 'history restores the previous album context');
await switching.next();
assert.equal(switching.currentId, 'a3');
await switching.playTrack('a1');
switching.addToQueue('b2');
await switching.next();
switching.toggleShuffle();
assert.equal(switching.currentId, 'b2');
assert.equal(switching.order[0], 'a1', 'shuffle during a queued song keeps the album anchor');
assert.equal(switching.upcoming().filter(x => !x.queued).length, 2);
switching.addToQueue('b2');
switching.audio.currentTime = 30;
await switching.next();
assert.equal(switching.audio.currentTime, 0, 'a repeated queue entry restarts the same track');
storage.clear();
storage.set('pharmacy-inc-state-v1', JSON.stringify({lastTrackId:'a1', position:73}));
const quickSwitch = make();
await quickSwitch.restore('a1');
await quickSwitch.playTrack('a2');
quickSwitch.audio.dispatchEvent(new Event('loadedmetadata'));
assert.equal(quickSwitch.audio.currentTime, 0, 'a quick track change does not inherit the restored position');

const emitted = [];
const completion = new Player({ onEvent: (kind) => emitted.push(kind) });
completion.setCatalog(catalog);
await completion.playTrack('a1');
completion.audio.dispatchEvent(new Event('ended'));
assert.ok(emitted.includes('track-ended'), 'natural track completion is reported before advancing');
assert.equal(completion.currentId, 'a2');
console.log("PASS: album boundaries, queued duplicates, history, repeat, shuffle, seek, volume, restoration and track completion");
