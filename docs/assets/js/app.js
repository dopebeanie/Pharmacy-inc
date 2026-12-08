/* Pharmacy INC. — catalog, library, lyrics and player UI. No backend required. */
import { ALBUMS as EMBED_ALBUMS, TRACKS as EMBED_TRACKS } from "./data.js?v=20261208";
import { Player, RepeatMode } from "./player.js?v=20261208";
import { Icons } from "./icons.js?v=20261208";
import { formatTime, esc, toast, parseLyrics, fetchText, riseIn } from "./ui.js?v=20261208";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let ALBUMS = EMBED_ALBUMS, TRACKS = EMBED_TRACKS;
try {
  const [albums, tracks] = await Promise.all(["albums", "tracks"].map(async (name) => {
    const r = await fetch(`data/${name}.json?v=20261208`);
    return r.ok ? r.json() : null;
  }));
  if (Array.isArray(albums) && Array.isArray(tracks) && albums.length && tracks.length) { ALBUMS = albums; TRACKS = tracks; }
} catch { /* Embedded snapshot keeps the catalog available if JSON fails. */ }
const albumById = new Map(ALBUMS.map((a) => [a.id, a]));
for (const t of TRACKS) t.albumTitle = albumById.get(t.albumId)?.title || "";
const byId = new Map(TRACKS.map((t) => [t.id, t]));
const player = new Player({ onEvent: onPlayer });
player.setCatalog(TRACKS);
$("#playerAudioSlot").append(player.audio);

const FAVORITES_KEY = "pharmacy-inc-favorites-v1";
let favorites = new Set();
try { const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY)); if (Array.isArray(saved)) favorites = new Set(saved.filter((id) => byId.has(id))); } catch { /* local storage is optional */ }
let activeAlbum = "pharmacy-3", onlyFavorites = false, query = "", sort = "order";
let scrubbing = false, lyricRequest = 0, lyricTrackId = null, lyricTimes = null, lyricLineEls = [], activeLyric = -1;
let lastTrackId = null, lastErrorAt = 0;

function iconButton(action, icon, label, extra = "") {
  return `<button class="icon-btn" data-act="${action}" aria-label="${esc(label)}" title="${esc(label)}" ${extra}>${Icons[icon]}</button>`;
}
function visibleTracks() {
  const words = query.trim().toLocaleLowerCase().replace(/ё/g, "е").split(/\s+/).filter(Boolean);
  const list = TRACKS.filter((t) => {
    if (activeAlbum !== "all" && t.albumId !== activeAlbum) return false;
    if (onlyFavorites && !favorites.has(t.id)) return false;
    const hay = `${t.title} ${t.artist} ${t.feat || ""} ${t.producer || ""} ${t.albumTitle}`.toLocaleLowerCase().replace(/ё/g, "е");
    return words.every((word) => hay.includes(word));
  });
  if (sort === "title") list.sort((a, b) => a.title.localeCompare(b.title, "ru"));
  if (sort === "short") list.sort((a, b) => a.duration - b.duration);
  if (sort === "long") list.sort((a, b) => b.duration - a.duration);
  return list;
}
function renderAlbums() {
  $("#albumGrid").innerHTML = ALBUMS.map((a, i) => {
    const total = a.trackIds.reduce((s, id) => s + (byId.get(id)?.duration || 0), 0);
    const short = a.shortTitle || `Pharmacy ${["I", "II", "III"][i]}`;
    const subtitle = a.title.slice(a.title.indexOf(":") + 1).trim();
    return `<article class="album-card${a.id === "pharmacy-3" ? " album-card--new" : ""}" style="--album-accent:${a.accent}">
      <button class="album-card__cover" data-cover="${a.cover}" data-cap="${esc(a.title)}" aria-label="00${i + 1} ${a.id === "pharmacy-3" ? "НОВАЯ ГЛАВА " : ""}↗ — Рассмотреть обложку ${esc(short)}"><img src="${a.cover}" alt="Обложка ${esc(a.title)}" width="600" height="600" loading="lazy"><span class="album-card__number" aria-hidden="true">00${i + 1}</span> ${a.id === "pharmacy-3" ? '<span class="album-card__tag" aria-hidden="true">НОВАЯ ГЛАВА</span> ' : ""}<span class="album-card__zoom" aria-hidden="true">↗</span></button>
      <div class="album-card__body"><p class="album-card__kicker">ГЛАВА 0${i + 1} <span>${a.year}</span></p>
        <h3><button data-open-album="${a.id}">${esc(short)}</button></h3><p class="album-card__sub">${esc(subtitle)}</p>
        <p class="album-card__desc">${esc(a.description || a.about || "")}</p>
        <div class="album-card__bottom"><span>${a.trackIds.length} треков <i>·</i> ${formatTime(total)}</span><button class="album-card__play" data-play-album="${a.id}" aria-label="Слушать ${esc(short)}">${Icons.play}</button></div>
      </div></article>`;
  }).join("");
  riseIn(document, ".album-card", { limit: 3, step: 90 });
}
function syncFilters() {
  $$("[data-filter]").forEach((b) => { const on = b.dataset.filter === activeAlbum; b.classList.toggle("is-on", on); b.setAttribute("aria-pressed", String(on)); });
  $$(".album-card").forEach((card) => card.classList.toggle("is-selected", $("[data-open-album]", card)?.dataset.openAlbum === activeAlbum));
  $("#favoritesFilter").classList.toggle("is-on", onlyFavorites);
  $("#favoritesFilter").setAttribute("aria-pressed", String(onlyFavorites));
  $("#favoriteCount").textContent = favorites.size;
}
function rowHTML(t) {
  const active = player.currentId === t.id, playing = active && player.playing, loved = favorites.has(t.id);
  return `<article class="track${active ? " is-active" : ""}${playing ? " is-playing" : ""}" data-track="${t.id}">
    <button class="track__num" data-act="play" aria-label="${String(t.trackNumber).padStart(2, "0")} — ${playing ? "Приостановить" : "Слушать"} ${esc(t.title)}"><span class="track__idx">${String(t.trackNumber).padStart(2, "0")}</span><span class="track__ic">${playing ? Icons.pause : Icons.play}</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></button>
    <img class="track__cover" src="${t.cover}" alt="" width="44" height="44" loading="lazy">
    <button class="track__main" data-act="play"><span class="track__title">${esc(t.title)}</span><span class="track__sub">${esc(t.artist)}${t.feat ? ` <span>feat. ${esc(t.feat)}</span>` : ""}</span>${t.producer ? `<span class="track__prod">prod. ${esc(t.producer)}</span>` : ""}</button>
    <span class="track__dur">${formatTime(t.duration)}</span><div class="track__menu">${iconButton("favorite", "heart", `${loved ? "Убрать из избранного:" : "В избранное:"} ${t.title}`, `aria-pressed="${loved}"`)}${iconButton("queue", "plus", `В очередь: ${t.title}`)}${iconButton("lyrics", "lyrics", `Текст: ${t.title}`)}${iconButton("download", "download", `Скачать: ${t.title}`)}</div></article>`;
}
function renderTracks(animate = false) {
  const list = visibleTracks();
  $("#trackCount").textContent = `${list.length} из ${TRACKS.length} треков`;
  $("#listDuration").textContent = list.length ? `${Math.floor(list.reduce((s, t) => s + t.duration, 0) / 60)} мин музыки` : "";
  $("#playVisible").disabled = $("#shuffleVisible").disabled = !list.length;
  $("#searchClear").hidden = !query;
  $("#trackList").innerHTML = list.length ? list.map(rowHTML).join("") : `<div class="empty">${onlyFavorites ? Icons.heart : Icons.search}<h3>${onlyFavorites && !favorites.size ? "Здесь будут любимые треки" : "Пока ничего не нашлось"}</h3><p>${onlyFavorites && !favorites.size ? "Нажмите на сердце рядом с треком — он останется здесь." : "Попробуйте другое название или сбросьте фильтры."}</p><button class="btn btn--ghost" data-reset>Показать все треки</button></div>`;
  if (animate) riseIn($("#trackList"), ".track", { limit: 12, step: 22, dy: 8, dur: 260 });
  syncFilters();
}
function openAlbum(id, scroll = true) {
  activeAlbum = id; onlyFavorites = false; query = ""; $("#search").value = "";
  renderTracks(true);
  if (scroll) $("#tracks").scrollIntoView({ behavior: calm.matches ? "instant" : "smooth" });
}
function refreshRows() {
  const focused = document.activeElement;
  const focusedTrack = focused.closest?.("[data-track]")?.dataset.track;
  const focusedAction = focused.dataset?.act;
  $$(".track.is-active, .track[data-track=\"" + CSS.escape(player.currentId || "") + "\"]").forEach((row) => { const t = byId.get(row.dataset.track); if (t) row.outerHTML = rowHTML(t); });
  if (focusedTrack && focusedAction && !document.contains(focused)) $(`.track[data-track="${CSS.escape(focusedTrack)}"] [data-act="${CSS.escape(focusedAction)}"]`)?.focus({ preventScroll: true });
}
function syncFavorite() {
  const loved = favorites.has(player.currentId);
  $("#btnFavorite").setAttribute("aria-pressed", String(loved));
  $("#btnFavorite").setAttribute("aria-label", loved ? "Убрать из избранного" : "Добавить в избранное");
  $("#favoriteCount").textContent = favorites.size;
}
function toggleFavorite(id) {
  if (!byId.has(id)) return;
  favorites.has(id) ? favorites.delete(id) : favorites.add(id);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites])); } catch { /* storage optional */ }
  const focused = document.activeElement, tid = focused.closest?.("[data-track]")?.dataset.track;
  if (onlyFavorites) renderTracks();
  else { const row = $(`.track[data-track="${CSS.escape(id)}"]`); if (row) row.outerHTML = rowHTML(byId.get(id)); }
  if (tid) $(`.track[data-track="${CSS.escape(tid)}"] [data-act="favorite"]`)?.focus({ preventScroll: true });
  syncFavorite();
  toast(favorites.has(id) ? "Сохранено в избранное" : "Убрано из избранного", "info", 1800);
}
function renderNP() {
  const t = player.current(); if (!t) return;
  $("#npCover").src = t.cover;
  $("#npTitle").textContent = t.title;
  $("#npArtist").textContent = `${t.artist}${t.feat ? ` · ${t.feat}` : ""}`;
  $("#npDetails").removeAttribute("aria-label");
  $("#npDetails").title = `Открыть текст песни: ${t.title}`;
  $("#btnPlay").innerHTML = player.loading ? '<span class="spinner"></span>' : player.playing ? Icons.pause : Icons.play;
  $("#btnPlay").setAttribute("aria-label", player.playing ? "Пауза (Space)" : "Играть (Space)");
  $(".player").classList.toggle("is-playing", player.playing);
  document.documentElement.style.setProperty("--playing-accent", albumById.get(t.albumId)?.accent || "#a78bfa");
  document.title = `${player.playing ? "♫ " : ""}${t.title} — Pharmacy INC.`;
  if (lastTrackId !== t.id) {
    lastTrackId = t.id;
    if (!calm.matches) $("#npCover").animate([{ opacity: 0.4, transform: "scale(.92)" }, { opacity: 1, transform: "scale(1)" }], { duration: 280 });
  }
  syncFavorite(); syncSeek();
}
function syncSeek() {
  const duration = Number.isFinite(player.audio.duration) ? player.audio.duration : player.current()?.duration || 0;
  $("#tDur").textContent = formatTime(duration);
  if (!scrubbing) {
    const current = player.audio.currentTime || 0;
    $("#tCur").textContent = formatTime(current);
    $("#seek").value = duration ? (current / duration) * 1000 : 0;
    $("#seek").style.setProperty("--fill", `${duration ? current / duration * 100 : 0}%`);
    $("#seek").setAttribute("aria-valuetext", `${formatTime(current)} из ${formatTime(duration)}`);
  }
  highlightLyric();
}
function syncVolume() {
  $("#vol").value = Math.round(player.volume * 100);
  $("#vol").style.setProperty("--fill", `${player.volume * 100}%`);
  $("#btnMute").innerHTML = player.muted || !player.volume ? Icons.mute : Icons.volume;
  $("#btnMute").setAttribute("aria-label", player.muted ? "Включить звук (M)" : "Выключить звук (M)");
}
function syncModes() {
  $("#btnShuffle").classList.toggle("is-on", player.shuffle);
  $("#btnShuffle").setAttribute("aria-pressed", String(player.shuffle));
  $("#btnRepeat").classList.toggle("is-on", player.repeat !== RepeatMode.OFF);
  $("#btnRepeat").innerHTML = player.repeat === RepeatMode.ONE ? Icons.repeatOne : Icons.repeat;
  $("#btnRepeat").setAttribute("aria-label", `Повтор: ${player.repeat === RepeatMode.OFF ? "выключен" : player.repeat === RepeatMode.ONE ? "один трек" : "весь список"} (R)`);
}

function showDialog(dialog) {
  for (const open of $$("dialog[open]")) if (open !== dialog) open.close();
  if (!dialog.open) dialog.showModal();
  document.body.classList.add("has-dialog");
}
function renderQueue() {
  const current = player.current();
  const following = player.upcoming().filter((x) => !x.queued);
  $("#queueCount").textContent = `Добавлено вручную: ${player.queue.length}`;
  $("#queueClear").disabled = !player.queue.length;
  const row = (t, action, index) => `<div class="q-row"><img src="${t.cover}" alt="" width="40" height="40"><button class="q-row__main" ${action === "queued" ? `data-play-queued="${index}"` : `data-play-upcoming="${t.id}"`}><strong>${esc(t.title)}</strong><span>${esc(t.artist)}</span></button><span class="q-row__duration">${formatTime(t.duration)}</span>${action === "queued" ? `<button class="icon-btn" data-remove-queue="${index}" aria-label="Убрать ${esc(t.title)} из очереди">${Icons.close}</button>` : ""}</div>`;
  $("#queueList").innerHTML = (current ? `<div class="q-now"><span class="kicker">СЕЙЧАС ${player.playing ? "ИГРАЕТ" : "В ПЛЕЕРЕ"}</span><strong>${esc(current.title)}</strong><span>${esc(current.albumTitle)}</span></div>` : "") +
    `<h3 class="q-sec">Моя очередь</h3>${player.queue.length ? player.queue.map((id, i) => row(byId.get(id), "queued", i)).join("") : '<p class="q-empty">Добавляйте треки кнопкой «+» в каталоге.</p>'}` +
    `<h3 class="q-sec">Далее по списку · ${following.length}</h3>${following.length ? following.map((x) => row(x.track, "context")).join("") : '<p class="q-empty">Это последний трек в списке.</p>'}`;
}
async function openLyrics(id = player.currentId) {
  const t = byId.get(id); if (!t) return;
  const token = ++lyricRequest;
  lyricTrackId = t.id; lyricTimes = null; lyricLineEls = []; activeLyric = -1;
  $("#lyricsTitle").textContent = t.title;
  $("#lyricsCredits").textContent = `${t.artist}${t.feat ? ` · feat. ${t.feat}` : ""}${t.producer ? ` / prod. ${t.producer}` : ""}`;
  $("#lyricsBody").innerHTML = '<div class="lyr-load"><span class="spinner"></span>Загрузка текста…</div>';
  $("#lyricsSource").innerHTML = t.geniusUrl ? `<a href="${esc(t.geniusUrl)}" target="_blank" rel="noopener noreferrer">Текст и кредиты на Genius ↗</a>` : "Текст песни из архива Pharmacy";
  showDialog($("#lyricsPanel"));
  try {
    const parsed = parseLyrics(await fetchText(t.lyrics));
    if (token !== lyricRequest || !$("#lyricsPanel").open) return;
    if (!parsed.lines.length) throw Error("empty");
    lyricTimes = parsed.synced ? parsed.times : null;
    $("#lyricsBody").innerHTML = parsed.lines.map((line, i) => `<p class="lyr-line${line.trim().startsWith("[") && !parsed.synced ? " lyr-section" : ""}${!line.trim() ? " lyr-empty" : ""}"${parsed.synced ? ` data-lyric-index="${i}"` : ""}>${esc(line)}</p>`).join("");
    lyricLineEls = $$(".lyr-line", $("#lyricsBody"));
    $("#lyricsBody").scrollTop = 0;
    highlightLyric();
  } catch {
    if (token !== lyricRequest || !$("#lyricsPanel").open) return;
    $("#lyricsBody").innerHTML = '<div class="empty"><h3>Текст пока недоступен</h3><p>Попробуйте открыть его чуть позже.</p></div>';
  }
}
function highlightLyric() {
  if (!lyricTimes || lyricTrackId !== player.currentId || !$("#lyricsPanel").open) return;
  let active = -1;
  lyricTimes.forEach((time, i) => { if (player.audio.currentTime >= time) active = i; });
  if (active === activeLyric) return;
  activeLyric = active;
  lyricLineEls.forEach((el, i) => el.classList.toggle("is-on", i === active));
  lyricLineEls[active]?.scrollIntoView({ block: "nearest", behavior: calm.matches ? "instant" : "smooth" });
}
function onPlayer(kind) {
  if (kind === "track" || kind === "state") { renderNP(); refreshRows(); if ($("#queuePanel").open) renderQueue(); }
  if (kind === "track" && $("#lyricsPanel").open && lyricTrackId !== player.currentId) openLyrics();
  if (kind === "time" || kind === "meta") syncSeek();
  if (kind === "volume") syncVolume();
  if (kind === "mode") syncModes();
  if (kind === "queue" && $("#queuePanel").open) renderQueue();
  if (kind === "error" && Date.now() - lastErrorAt > 2000) { lastErrorAt = Date.now(); toast("Не удалось загрузить аудио. Попробуйте снова или выберите другой трек.", "error", 4500); renderNP(); }
  if (kind === "blocked") toast("Нажмите кнопку воспроизведения, чтобы начать слушать.", "info");
  if (kind === "ended-queue") toast("Список воспроизведения завершён", "info");
}
function downloadTrack(id = player.currentId) {
  const t = byId.get(id); if (!t) return;
  const link = document.createElement("a");
  link.href = t.src; link.download = `${t.artist} - ${t.title}`.replace(/[<>:"/\\|?*]/g, "_") + "." + t.src.split(".").pop();
  document.body.append(link); link.click(); link.remove();
  toast(`Скачивание: ${t.title}`, "download");
}
async function playList(shuffle = false) {
  const ids = visibleTracks().map((t) => t.id); if (!ids.length) return;
  if (player.shuffle !== shuffle) player.toggleShuffle();
  const first = shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0];
  await player.playTrack(first, { contextIds: ids });
}
function releaseDate() {
  const released = new Date() >= new Date(2026, 11, 12);
  $("#releaseStatus").textContent = released ? "УЖЕ ЗДЕСЬ" : "НОВАЯ ГЛАВА";
  const days = Math.ceil((new Date(2026, 11, 12) - new Date()) / 86400000);
  $("#releaseCountdown").innerHTML = `<span class="signal" aria-hidden="true"></span>${released ? "Третья глава уже здесь. История продолжается." : days > 1 ? `До релиза: ${days} ${days % 10 === 1 && days % 100 !== 11 ? "день" : days % 10 >= 2 && days % 10 <= 4 && !(days % 100 >= 12 && days % 100 <= 14) ? "дня" : "дней"} · 12 декабря 2026` : "Релиз уже завтра · 12 декабря 2026"}`;
}

// Native dialogs handle Escape, focus trapping and focus restoration.
for (const dialog of $$("dialog")) {
  dialog.addEventListener("close", () => { if (dialog.id === "lyricsPanel") lyricRequest++; document.body.classList.toggle("has-dialog", !!$("dialog[open]")); });
  dialog.addEventListener("click", (e) => { if (e.target !== dialog) return; const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); });
}
$("#lyricsClose").onclick = () => $("#lyricsPanel").close();
$("#queueClose").onclick = () => $("#queuePanel").close();
$("#lightboxClose").onclick = () => $("#lightbox").close();
$("#btnPlay").onclick = () => player.toggle();
$("#btnPrev").onclick = () => player.prev();
$("#btnNext").onclick = () => player.next();
$("#btnShuffle").onclick = () => player.toggleShuffle();
$("#btnRepeat").onclick = () => player.cycleRepeat();
$("#btnMute").onclick = () => player.toggleMute();
$("#btnFavorite").onclick = () => toggleFavorite(player.currentId);
$("#btnDownload").onclick = () => downloadTrack();
$("#btnLyrics").onclick = $("#npDetails").onclick = () => openLyrics();
$("#btnQueue").onclick = () => { renderQueue(); showDialog($("#queuePanel")); };
$("#queueClear").onclick = () => player.clearQueue();
$("#vol").oninput = (e) => player.setVolume(+e.target.value / 100);
$("#seek").oninput = (e) => {
  scrubbing = true;
  const duration = player.audio.duration || player.current()?.duration || 0;
  $("#tCur").textContent = formatTime(+e.target.value / 1000 * duration);
  e.target.style.setProperty("--fill", `${+e.target.value / 10}%`);
};
$("#seek").onchange = (e) => { scrubbing = false; player.seekTo(+e.target.value / 1000 * (player.audio.duration || 0)); syncSeek(); };
$("#seek").addEventListener("pointercancel", () => { scrubbing = false; syncSeek(); });
$("#search").oninput = (e) => { query = e.target.value; renderTracks(); };
$("#searchClear").onclick = () => { query = ""; $("#search").value = ""; renderTracks(); $("#search").focus(); };
$("#sort").onchange = (e) => { sort = e.target.value; renderTracks(true); };
$("#favoritesFilter").onclick = () => { onlyFavorites = !onlyFavorites; if (onlyFavorites) { activeAlbum = "all"; query = ""; $("#search").value = ""; } renderTracks(true); };
$("#playVisible").onclick = () => playList();
$("#shuffleVisible").onclick = () => playList(true);
document.addEventListener("click", async (e) => {
  const filter = e.target.closest("[data-filter]");
  if (filter) { activeAlbum = filter.dataset.filter; renderTracks(true); return; }
  const reset = e.target.closest("[data-reset]");
  if (reset) { onlyFavorites = false; sort = "order"; $("#sort").value = sort; openAlbum("all", false); return; }
  const open = e.target.closest("[data-open-album]");
  if (open) { openAlbum(open.dataset.openAlbum); return; }
  const albumPlay = e.target.closest("[data-play-album]");
  if (albumPlay) { const a = albumById.get(albumPlay.dataset.playAlbum); if (a) { openAlbum(a.id, false); if (player.shuffle) player.toggleShuffle(); await player.playTrack(a.trackIds[0], { contextIds: a.trackIds }); } return; }
  const cover = e.target.closest("[data-cover]");
  if (cover) { $("#lightboxImg").src = cover.dataset.cover; $("#lightboxCap").textContent = cover.dataset.cap; showDialog($("#lightbox")); return; }
  const row = e.target.closest("[data-track]");
  if (row) {
    const id = row.dataset.track, action = e.target.closest("[data-act]")?.dataset.act || "play";
    if (action === "favorite") toggleFavorite(id);
    else if (action === "queue") { player.addToQueue(id); toast(`В очереди: ${byId.get(id).title}`, "queue"); }
    else if (action === "lyrics") openLyrics(id);
    else if (action === "download") downloadTrack(id);
    else if (player.currentId === id) player.toggle();
    else await player.playTrack(id, { contextIds: visibleTracks().map((t) => t.id) });
    return;
  }
  const remove = e.target.closest("[data-remove-queue]");
  if (remove) { player.removeFromQueue(+remove.dataset.removeQueue); return; }
  const queued = e.target.closest("[data-play-queued]");
  if (queued) { await player.playQueued(+queued.dataset.playQueued); return; }
  const upcoming = e.target.closest("[data-play-upcoming]");
  if (upcoming) { player.remember(); player.pos = player.order.indexOf(upcoming.dataset.playUpcoming); await player.load(upcoming.dataset.playUpcoming, { remember: false }); return; }
  const lyric = e.target.closest("[data-lyric-index]");
  if (lyric && lyricTrackId === player.currentId) player.seekTo(lyricTimes[+lyric.dataset.lyricIndex]);
});
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.target.closest("input, textarea, select, [contenteditable=true]")) return;
  if (e.key === "Escape") return;
  const dialog = $("dialog[open]");
  if (e.key === "/" && !dialog) { e.preventDefault(); $("#search").focus(); $("#tracks").scrollIntoView(); return; }
  if (e.key === " " && e.target.closest("button, a, summary")) return;
  const key = e.code;
  if (key === "Space") { e.preventDefault(); player.toggle(); }
  else if (key === "ArrowLeft") { e.preventDefault(); player.seekBy(-10); }
  else if (key === "ArrowRight") { e.preventDefault(); player.seekBy(10); }
  else if (key === "ArrowUp") { e.preventDefault(); player.setVolume(player.volume + .05); }
  else if (key === "ArrowDown") { e.preventDefault(); player.setVolume(player.volume - .05); }
  else if (key === "KeyM") player.toggleMute();
  else if (key === "KeyS") player.toggleShuffle();
  else if (key === "KeyR") player.cycleRepeat();
  else if (key === "KeyL") openLyrics();
  else if (key === "KeyQ") { renderQueue(); showDialog($("#queuePanel")); }
});

$$('[data-icon]').forEach((el) => { el.innerHTML = Icons[el.dataset.icon] || ""; });
$("#albumFilter").innerHTML = [{ id: "all", title: "Все треки" }, ...ALBUMS.map((a, i) => ({ id: a.id, title: `Pharmacy ${["I", "II", "III"][i]}` }))].map((a) => `<button data-filter="${a.id}" aria-pressed="false">${a.title}</button>`).join("");
renderAlbums(); renderTracks(); syncModes(); syncVolume();
$("#statAlbums").textContent = ALBUMS.length;
$("#statTracks").textContent = TRACKS.length;
const total = TRACKS.reduce((s, t) => s + t.duration, 0);
$("#statTime").textContent = `${Math.floor(total / 3600)}ч ${Math.floor(total % 3600 / 60)}м`;
$("#releaseDuration").textContent = `${Math.floor(TRACKS.filter((t) => t.albumId === "pharmacy-3").reduce((s, t) => s + t.duration, 0) / 60)} мин`;
$("#year").textContent = new Date().getFullYear();
releaseDate(); setInterval(releaseDate, 60000);
await player.restore(ALBUMS.find((a) => a.id === "pharmacy-3")?.trackIds[0] || TRACKS[0]?.id);
renderNP();
