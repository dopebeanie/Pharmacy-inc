/* Pharmacy INC. — audio, album contexts, queue, history and session restoration. */
export const RepeatMode = { OFF: "off", ALL: "all", ONE: "one" };
const LS_KEY = "pharmacy-inc-state-v1";
const readState = () => { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; } };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export class Player {
  constructor({ onEvent = () => {} } = {}) {
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.onEvent = onEvent;
    this.tracks = [];
    this.byId = new Map();
    this.context = [];
    this.order = [];
    this.pos = -1;
    this.currentId = null;
    this.queue = [];
    this.history = [];
    this.loading = false;
    this.request = 0;
    this.saved = readState();
    this.volume = Number.isFinite(this.saved.volume) ? clamp(this.saved.volume, 0, 1) : 0.85;
    this.muted = !!this.saved.muted;
    this.shuffle = !!this.saved.shuffle;
    this.repeat = Object.values(RepeatMode).includes(this.saved.repeat) ? this.saved.repeat : RepeatMode.OFF;
    this.lastTrackId = this.saved.lastTrackId || null;
    this.audio.volume = this.volume;
    this.audio.muted = this.muted;
    this.lastSavedAt = 0;
    this.audio.addEventListener("timeupdate", () => {
      this.emit("time");
      this.updatePosition();
      if (Date.now() - this.lastSavedAt > 5000) this.save();
    });
    this.audio.addEventListener("loadedmetadata", () => {
      if (this.restorePosition != null) {
        this.seekTo(this.restorePosition);
        this.restorePosition = null;
      }
      this.emit("meta");
    });
    for (const event of ["play", "pause", "ended"]) this.audio.addEventListener(event, () => {
      this.save();
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = this.playing ? "playing" : "paused";
      this.emit("state");
    });
    this.audio.addEventListener("ended", () => { this.emit("track-ended"); this.next(true); });
    this.audio.addEventListener("seeked", () => { this.save(); this.emit("time"); });
    this.audio.addEventListener("waiting", () => { this.loading = true; this.emit("state"); });
    this.audio.addEventListener("canplay", () => { this.loading = false; this.emit("state"); });
    this.audio.addEventListener("error", () => { this.loading = false; this.emit("error"); });
    addEventListener("pagehide", () => this.save());
    if ("mediaSession" in navigator) {
      const actions = { play: () => this.play(), pause: () => this.pause(), previoustrack: () => this.prev(), nexttrack: () => this.next(), seekto: (d) => this.seekTo(d.seekTime), seekforward: (d) => this.seekBy(d.seekOffset || 10), seekbackward: (d) => this.seekBy(-(d.seekOffset || 10)) };
      for (const [action, handler] of Object.entries(actions)) {
        try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
      }
    }
  }

  setCatalog(tracks) {
    this.tracks = tracks.slice();
    this.byId = new Map(tracks.map((t) => [t.id, t]));
    this.queue = Array.isArray(this.saved.queue) ? this.saved.queue.filter((id) => this.byId.has(id)) : [];
  }

  current() { return this.byId.get(this.currentId) || null; }
  get playing() { return !this.audio.paused && !this.audio.ended; }

  setContext(ids, startId) {
    this.context = [...new Set(ids)].filter((id) => this.byId.has(id));
    this.rebuildOrder(startId);
  }

  rebuildOrder(keepId = this.currentId) {
    this.order = this.context.slice();
    if (this.shuffle) {
      for (let i = this.order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
      }
      // Start a shuffled context with the selected song, so every other track follows.
      if (this.order.includes(keepId)) this.order = [keepId, ...this.order.filter((id) => id !== keepId)];
    }
    this.pos = this.order.indexOf(keepId);
    this.emit("queue");
  }

  async restore(defaultId) {
    const id = this.byId.has(this.lastTrackId) ? this.lastTrackId : defaultId;
    const track = this.byId.get(id);
    if (!track) return;
    const savedContext = Array.isArray(this.saved.context) ? this.saved.context.filter((x) => this.byId.has(x)) : [];
    this.setContext(savedContext.length ? savedContext : this.tracks.filter((t) => t.albumId === track.albumId).map((t) => t.id), id);
    if (Array.isArray(this.saved.order) && this.saved.order.length === this.context.length && new Set(this.saved.order).size === this.context.length && this.saved.order.every((x) => this.context.includes(x))) {
      this.order = this.saved.order.slice();
      this.pos = Number.isInteger(this.saved.pos) ? clamp(this.saved.pos, -1, this.order.length - 1) : this.order.indexOf(id);
    }
    const position = id === this.lastTrackId && Number.isFinite(this.saved.position) ? this.saved.position : 0;
    await this.load(id, { autoplay: false, remember: false, position });
  }

  async playTrack(id, { autoplay = true, contextIds } = {}) {
    const track = this.byId.get(id);
    if (!track) return false;
    this.remember();
    this.setContext(contextIds || this.tracks.filter((t) => t.albumId === track.albumId).map((t) => t.id), id);
    return this.load(id, { autoplay, remember: false });
  }

  remember() {
    if (!this.currentId) return;
    this.history.push({ id: this.currentId, pos: this.pos, context: this.context.slice(), order: this.order.slice() });
    if (this.history.length > 100) this.history.shift();
  }

  async load(id, { autoplay = true, remember = true, position = 0 } = {}) {
    const track = this.byId.get(id);
    if (!track) return false;
    if (remember) this.remember();
    this.currentId = id;
    this.loading = false;
    this.restorePosition = position;
    if (this.audio.getAttribute("data-tid") !== id) {
      this.audio.setAttribute("data-tid", id);
      this.audio.src = track.src;
    } else {
      this.audio.currentTime = position;
      this.restorePosition = null;
    }
    if ("mediaSession" in navigator && typeof MediaMetadata !== "undefined") {
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist, album: track.albumTitle || "", artwork: [{ src: track.cover, type: "image/jpeg" }] }); } catch { /* unsupported metadata */ }
    }
    this.emit("track");
    this.save();
    return autoplay ? this.play() : true;
  }

  async play() {
    if (!this.current()) return false;
    const token = ++this.request;
    try {
      await this.audio.play();
      if (token === this.request) this.emit("state");
      return true;
    } catch (error) {
      if (token === this.request && error.name !== "AbortError") this.emit(error.name === "NotAllowedError" ? "blocked" : "error");
      return false;
    }
  }

  pause() { this.request++; this.audio.pause(); this.save(); }
  toggle() { return this.audio.paused ? this.play() : (this.pause(), Promise.resolve(false)); }

  next(auto = false) {
    if (auto && this.repeat === RepeatMode.ONE) { this.audio.currentTime = 0; return this.play(); }
    if (this.queue.length) {
      const id = this.queue.shift();
      this.emit("queue");
      return this.load(id);
    }
    let next = this.pos + 1;
    if (next >= this.order.length) {
      if (this.repeat !== RepeatMode.ALL || !this.order.length) { this.pause(); this.emit("ended-queue"); return; }
      next = 0;
    }
    this.remember();
    this.pos = next;
    return this.load(this.order[next], { remember: false });
  }

  prev() {
    if (this.audio.currentTime > 3) { this.seekTo(0); return; }
    const prev = this.history.pop();
    if (prev) { this.pos = prev.pos; this.context = prev.context; this.order = prev.order; return this.load(prev.id, { remember: false }); }
    if (this.pos > 0) { this.pos--; return this.load(this.order[this.pos], { remember: false }); }
    this.seekTo(0);
  }

  upcoming() {
    const following = this.order.slice(this.pos + 1);
    if (this.repeat === RepeatMode.ALL) following.push(...this.order.slice(0, this.pos + 1));
    return [...this.queue.map((id, index) => ({ track: this.byId.get(id), queued: true, index })), ...following.map((id) => ({ track: this.byId.get(id), queued: false }))].filter((x) => x.track);
  }

  playQueued(index) {
    if (index < 0 || index >= this.queue.length) return;
    const [id] = this.queue.splice(index, 1);
    this.emit("queue");
    return this.load(id);
  }
  addToQueue(id) { if (!this.byId.has(id)) return false; this.queue.push(id); this.save(); this.emit("queue"); return true; }
  removeFromQueue(index) { this.queue.splice(index, 1); this.save(); this.emit("queue"); }
  clearQueue() { this.queue = []; this.save(); this.emit("queue"); }
  toggleShuffle() { const anchor = this.context.includes(this.currentId) ? this.currentId : this.order[this.pos]; this.shuffle = !this.shuffle; this.rebuildOrder(anchor); this.save(); this.emit("mode"); return this.shuffle; }
  cycleRepeat() { this.repeat = this.repeat === RepeatMode.OFF ? RepeatMode.ALL : this.repeat === RepeatMode.ALL ? RepeatMode.ONE : RepeatMode.OFF; this.save(); this.emit("mode"); return this.repeat; }
  seekTo(sec) {
    if (!Number.isFinite(sec) || !Number.isFinite(this.audio.duration)) return;
    this.audio.currentTime = clamp(sec, 0, this.audio.duration);
    this.updatePosition();
  }
  seekBy(delta) { this.seekTo(this.audio.currentTime + delta); }
  setVolume(v) { this.volume = clamp(v, 0, 1); this.audio.volume = this.volume; if (this.volume > 0) this.muted = false; this.audio.muted = this.muted; this.save(); this.emit("volume"); }
  toggleMute() { this.muted = !this.muted; this.audio.muted = this.muted; this.save(); this.emit("volume"); }
  updatePosition() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState || !Number.isFinite(this.audio.duration) || this.audio.duration <= 0) return;
    try { navigator.mediaSession.setPositionState({ duration: this.audio.duration, position: clamp(this.audio.currentTime, 0, this.audio.duration), playbackRate: this.audio.playbackRate }); } catch { /* unsupported */ }
  }
  save() {
    this.lastSavedAt = Date.now();
    try { localStorage.setItem(LS_KEY, JSON.stringify({ volume: this.volume, muted: this.muted, shuffle: this.shuffle, repeat: this.repeat, lastTrackId: this.currentId, position: this.restorePosition ?? this.audio.currentTime, queue: this.queue, context: this.context, order: this.order, pos: this.pos })); } catch { /* storage unavailable */ }
  }
  emit(kind) { this.onEvent(kind, this); }
}
