/* Pharmacy INC. — catalog, library, reviews, lyrics and player UI. */
import { ALBUMS as EMBED_ALBUMS, TRACKS as EMBED_TRACKS } from "./data.js?v=20261209";
import { Player, RepeatMode } from "./player.js?v=20261209";
import { Icons } from "./icons.js?v=20261210";
import { formatTime, esc, toast, parseLyrics, fetchText, riseIn, enhance, parallaxCovers, ambientCursor } from "./ui.js?v=20261209";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./supabase-config.js?v=20261211";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let ALBUMS = EMBED_ALBUMS, TRACKS = EMBED_TRACKS;
try {
  const [albums, tracks] = await Promise.all(["albums", "tracks"].map(async (name) => {
    const r = await fetch(`data/${name}.json?v=20261209`);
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
const RATINGS_KEY = "pharmacy-inc-ratings-v1";
const LISTENED_KEY = "pharmacy-inc-listened-v1";
const VOTER_ID_KEY = "pharmacy-inc-voter-id-v1";
const VOTER_SECRET_KEY = "pharmacy-inc-voter-secret-v1";
const supabaseReady = (() => {
  try { return new URL(SUPABASE_URL).protocol === "https:" && Boolean(SUPABASE_ANON_KEY); }
  catch { return false; }
})();
function createVoterId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
let voterId = createVoterId();
let voterSecret = `${createVoterId()}${createVoterId()}`;
try {
  voterId = localStorage.getItem(VOTER_ID_KEY) || voterId;
  voterSecret = localStorage.getItem(VOTER_SECRET_KEY) || voterSecret;
  localStorage.setItem(VOTER_ID_KEY, voterId);
  localStorage.setItem(VOTER_SECRET_KEY, voterSecret);
} catch { /* Keep valid session credentials when browser storage is unavailable. */ }
let favorites = new Set();
try { const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY)); if (Array.isArray(saved)) favorites = new Set(saved.filter((id) => byId.has(id))); } catch { /* local storage is optional */ }
let ratings = [];
let listened = {};
try {
  const savedRatings = JSON.parse(localStorage.getItem(RATINGS_KEY));
  if (Array.isArray(savedRatings)) ratings = savedRatings.filter((x) => x && x.albumId && x.user).map((x) => ({ ...x, voterId: x.voterId || voterId }));
  const savedListened = JSON.parse(localStorage.getItem(LISTENED_KEY));
  if (savedListened && typeof savedListened === "object") listened = savedListened;
} catch { /* storage is optional */ }
async function loadPublicRatings() {
  if (!supabaseReady) return;
  try {
    const response = await fetch(`${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/pharmacy_ratings?select=album_id,voter_id,nickname,album_scores,track_scores,top_tracks,best_track,updated_at&order=updated_at.desc`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Supabase HTTP ${response.status}`);
    const rows = await response.json();
    const remote = rows.map((x) => ({ albumId: x.album_id, voterId: x.voter_id, user: x.nickname, album: x.album_scores || {}, tracks: x.track_scores || {}, top: x.top_tracks || [], best: x.best_track || "", updatedAt: x.updated_at }));
    const merged = new Map(remote.map((x) => [`${x.albumId}:${x.voterId}`, x]));
    const pendingSync = [];
    for (const x of ratings.filter((item) => item.voterId === voterId)) {
      const key = `${x.albumId}:${x.voterId}`;
      if (!merged.has(key) || new Date(x.updatedAt || 0) > new Date(merged.get(key).updatedAt || 0)) {
        const remoteRecord = merged.get(key);
        merged.set(key, x.album?.overall == null && remoteRecord ? { ...remoteRecord, ...x, album: remoteRecord.album, top: remoteRecord.top, best: remoteRecord.best, tracks: { ...remoteRecord.tracks, ...x.tracks } } : x);
        pendingSync.push(x);
      }
    }
    ratings = [...merged.values()];
    for (const x of pendingSync) await postPublicRating(x);
  } catch (error) {
    console.warn("Public ratings unavailable; showing saved browser ratings.", error);
    if ($("#toasts")) toast("Общие оценки временно недоступны", "error", 4200);
  }
}
await loadPublicRatings();
let activeAlbum = "pharmacy-3", onlyFavorites = false, query = "", sort = "order";
const sortLabels = { order: "По треклисту", title: "По названию", short: "Сначала короткие", long: "Сначала длинные" };
let scrubbing = false, lyricRequest = 0, lyricTrackId = null, lyricTimes = null, lyricLineEls = [], activeLyric = -1;
let lastTrackId = null, lastErrorAt = 0;
let ratingDraft = null;
let trackRatingDraft = null;
const ratingPromptsShown = new Set();
const ratingSteps = ["identity", "album", "tracks", "top", "best"];
const trackCriteria = [
  ["text", "Текст трека", "Смысл, панчи, рифмы"],
  ["meaning", "Смысл трека", "История и эмоция"],
  ["beat", "Бит на треке", "Продакшн и атмосфера"],
  ["mix", "Сведение трека", "Баланс и детали"],
  ["sound", "В целом звучание", "Как работает трек целиком"],
];
const albumCriteria = [
  ["overall", "Средняя оценка альбома", "Общее впечатление"],
  ["visual", "Визуал альбома", "Обложка, дизайн, стиль"],
  ["titles", "Названия треков", "Насколько точно они работают"],
];
const ratingStepsLabels = { identity: "О вас", album: "Альбом", tracks: "Треки", top: "Топ-5", best: "Главный трек" };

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
    const avg = averageAlbumRating(a.id);
    const reviews = ratings.filter((x) => x.albumId === a.id && x.album?.overall != null);
    return `<article class="album-card${a.id === "pharmacy-3" ? " album-card--new" : ""}" data-open-album="${a.id}" data-spot style="--album-accent:${a.accent}">
      <header class="album-card__edition"><span>CHAPTER / 0${i + 1}</span><span>${a.year}</span></header>
      <button class="album-card__cover" data-open-album="${a.id}" data-cover="${a.cover}" data-cap="${esc(a.title)}" aria-label="00${i + 1} ${a.id === "pharmacy-3" ? "НОВАЯ ГЛАВА " : ""}↗ — Открыть треклист ${esc(short)}"><img src="${a.cover}" alt="Обложка ${esc(a.title)}" width="600" height="600" loading="lazy" data-plx><span class="album-card__number" aria-hidden="true">00${i + 1}</span> ${a.id === "pharmacy-3" ? '<span class="album-card__tag" aria-hidden="true">НОВАЯ ГЛАВА</span> ' : ""}<span class="album-card__zoom" aria-hidden="true">ОТКРЫТЬ ↗</span></button>
      <div class="album-card__body">
        <h3><button data-open-album="${a.id}">${esc(short)}</button></h3><p class="album-card__sub">${esc(subtitle)}</p>
        <p class="album-card__desc">${esc(a.description || a.about || "")}</p>
      </div>
        <div class="album-card__rating"><div class="album-card__score">${ratingDisplay(avg, reviews.length > 0)}</div><button class="album-card__rate" data-rate-album="${a.id}">${Icons.star}${reviews.some((x) => x.voterId === voterId) ? "Изменить оценку" : "Оценить альбом"}</button><button class="album-card__reviews" data-open-ratings="${a.id}">Оценки слушателей · ${reviews.length} ↗</button></div>
        <div class="album-card__bottom"><span>${a.trackIds.length} треков <i>·</i> ${formatTime(total)}</span><button class="album-card__play" data-play-album="${a.id}" aria-label="Слушать ${esc(short)}">${Icons.play}</button></div>
      </article>`;
  }).join("");
  riseIn(document, ".album-card", { limit: 3, step: 90 });
  enhance(document); parallaxCovers();
}
function ratingDisplay(value, hasRatings = false) { return hasRatings ? `<strong>${value.toFixed(1)}</strong><span>/ 10</span>` : `<strong>—</strong><span>нет оценок</span>`; }
function averageAlbumRating(albumId) {
  const rows = ratings.filter((x) => x.albumId === albumId && x.album?.overall != null);
  if (!rows.length) return null;
  return rows.reduce((sum, x) => sum + Number(x.album.overall), 0) / rows.length;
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
  const rated = ratings.some((item) => item.voterId === voterId && item.tracks?.[t.id]);
  return `<article class="track${active ? " is-active" : ""}${playing ? " is-playing" : ""}" data-track="${t.id}">
    <button class="track__num" data-act="play" aria-label="${String(t.trackNumber).padStart(2, "0")} — ${playing ? "Приостановить" : "Слушать"} ${esc(t.title)}"><span class="track__idx">${String(t.trackNumber).padStart(2, "0")}</span><span class="track__ic">${playing ? Icons.pause : Icons.play}</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></button>
    <img class="track__cover" src="${t.cover}" alt="" width="44" height="44" loading="lazy">
    <button class="track__main" data-act="play"><span class="track__title">${esc(t.title)}${t.producer ? ` <small class="track__prod">prod by ${esc(t.producer)}</small>` : ""}</span><span class="track__sub">${esc(t.artist)}${t.feat ? ` <span>feat. ${esc(t.feat)}</span>` : ""}</span></button>
    <button class="track__rating" data-open-ratings="${t.albumId}" data-rating-track="${t.id}" aria-label="Посмотреть оценки трека: ${esc(t.title)}">${trackAverageDisplay(t.id)}</button><span class="track__dur">${formatTime(t.duration)}</span><div class="track__menu">${iconButton("favorite", "heart", `${loved ? "Убрать из избранного:" : "В избранное:"} ${t.title}`, `aria-pressed="${loved}"`)}${iconButton("queue", "plus", `В очередь: ${t.title}`)}${iconButton("lyrics", "lyrics", `Текст: ${t.title}`)}<button class="track__rate${rated ? " is-rated" : ""}" data-act="rate" aria-label="${rated ? "Изменить оценку" : "Оценить трек"}: ${esc(t.title)}">${Icons.star}<span>${rated ? "Оценён" : "Оценить"}</span></button>${iconButton("download", "download", `Скачать: ${t.title}`)}</div></article>`;
}
function trackAverageDisplay(id) {
  const rows = ratings.filter((x) => x.tracks?.[id]);
  if (!rows.length) return "—";
  const values = rows.map((x) => {
    const scores = trackCriteria.map(([key]) => Number(x.tracks[id][key])).filter(Number.isFinite);
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  }).filter((x) => x != null);
  return values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1) : "—";
}
function postPublicRating(record, trackId = null) {
  return fetch(`${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/rpc/submit_pharmacy_rating`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal", "x-client-info": voterSecret },
    body: JSON.stringify({ p_rating: { album_id: record.albumId, voter_id: record.voterId, nickname: record.user, album_scores: trackId ? {} : record.album, track_scores: trackId ? { [trackId]: record.tracks[trackId] } : record.tracks, top_tracks: trackId ? [] : record.top, best_track: trackId ? "" : record.best, edit_secret: voterSecret } }),
    signal: AbortSignal.timeout(10000),
  }).then((response) => {
    if (!response.ok) throw new Error(`Supabase HTTP ${response.status}`);
    return response;
  });
}
function ratingScoresMarkup(scores, criteria) {
  return criteria.map(([key, label]) => `<span class="review-score"><b>${esc(label)}</b><i>${Number(scores?.[key] ?? 0)}/10</i></span>`).join("");
}
function trackReviewMarkup(record, track) {
  const score = record.tracks?.[track.id];
  if (!score) return "";
  const people = [track.artist, ...(track.feat || "").split(",").filter(Boolean).map((name) => name.trim())];
  const parts = Array.isArray(score.parts) ? score.parts.map((value, index) => `<span class="review-part"><b>${esc(people[index] || `Исполнитель ${index + 1}`)}</b><i>${Number(value)}/10</i></span>`).join("") : "";
  return `<article class="review-track"><div><strong>${String(track.trackNumber).padStart(2, "0")} · ${esc(track.title)}</strong><span>${ratingScoresMarkup(score, trackCriteria)}</span>${parts ? `<span class="review-parts">${parts}</span>` : ""}</div></article>`;
}
function openRatingsBoard(albumId, trackId = "") {
  const album = albumById.get(albumId);
  if (!album) return;
  const focusedTrack = byId.get(trackId);
  const rows = ratings.filter((item) => item.albumId === albumId && (focusedTrack ? item.tracks?.[trackId] : item.album?.overall != null)).sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  const average = focusedTrack ? trackAverageDisplay(trackId) : averageAlbumRating(albumId)?.toFixed(1);
  $("#ratingsBoardTitle").textContent = focusedTrack ? `Оценки трека: ${focusedTrack.title}` : `Оценки · ${album.shortTitle || album.title.split(":")[0]}`;
  $("#ratingsBoardSummary").textContent = `${rows.length} ${rows.length === 1 ? "слушатель" : "слушателей"} · средняя оценка ${average == null || average === "—" ? "—" : `${average}/10`}`;
  const bestCounts = new Map();
  for (const record of rows) if (record.best) bestCounts.set(record.best, (bestCounts.get(record.best) || 0) + 1);
  const leaders = [...bestCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const trackSummary = focusedTrack ? (() => {
    const scored = rows.filter((item) => item.tracks?.[focusedTrack.id]);
    const criteriaAverages = trackCriteria.map(([key, label]) => {
      const values = scored.map((item) => Number(item.tracks[focusedTrack.id][key])).filter(Number.isFinite);
      return `<span class="review-score"><b>${esc(label)}</b><i>${values.length ? `${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}/10` : "—"}</i></span>`;
    }).join("");
    return `<section class="review-focus"><h3>Средние оценки трека</h3><p>${scored.length} ${scored.length === 1 ? "оценка" : "оценок"}</p><div class="review-scores">${criteriaAverages}</div><div class="review-focus__people">${scored.map((item) => `<article><strong>${esc(item.user)}</strong>${trackReviewMarkup(item, focusedTrack)}</article>`).join("") || "<p>Пока нет оценок этого трека.</p>"}</div></section>`;
  })() : "";
  const albumReviews = focusedTrack ? "" : rows.length ? rows.map((record) => `<article class="review-card"><header><div><strong>${esc(record.user)}</strong><small>${record.updatedAt ? new Date(record.updatedAt).toLocaleDateString("ru-RU") : "Оценка слушателя"}</small></div><b class="review-overall">${Number(record.album.overall).toFixed(1)}<small>/10</small></b></header><div class="review-scores">${ratingScoresMarkup(record.album, albumCriteria)}</div><p class="review-best"><b>Главный трек:</b> ${esc(byId.get(record.best)?.title || "не указан")}</p><ol class="review-top">${(record.top || []).map((id) => byId.has(id) ? `<li>${esc(byId.get(id).title)}</li>` : "").join("")}</ol><details class="review-track-list"><summary>Оценки треков и участников фитов</summary>${album.trackIds.map((id) => trackReviewMarkup(record, byId.get(id))).join("")}</details></article>`).join("") : '<p class="review-empty">Пока нет опубликованных оценок для этого альбома.</p>';
  $("#ratingsBoardBody").innerHTML = `${!supabaseReady ? '<p class="review-setup">Общая база ещё не подключена. Сейчас отображаются только оценки, сохранённые в этом браузере.</p>' : ""}${focusedTrack ? trackSummary : leaders.length ? `<section class="review-leaders"><h3>Чаще всего выбирают главным</h3>${leaders.map(([id, count]) => `<span>${esc(byId.get(id)?.title || "Трек")} <b>${count}</b></span>`).join("")}</section>` : ""}${albumReviews}`;
  showDialog($("#ratingsBoard"));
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
function startRating(albumId) {
  const album = albumById.get(albumId);
  if (!album) return;
  let preferredUser = "";
  try { preferredUser = localStorage.getItem("pharmacy-inc-user") || ""; } catch { /* storage is optional */ }
  const previous = ratings.find((x) => x.albumId === albumId && x.voterId === voterId);
  ratingDraft = {
    albumId,
    voterId,
    step: "identity",
    user: previous?.user || preferredUser,
    album: previous?.album ? { ...previous.album } : {},
    tracks: previous?.tracks ? JSON.parse(JSON.stringify(previous.tracks)) : {},
    top: previous?.top ? [...previous.top] : [],
    best: previous?.best || "",
  };
  for (const [key] of albumCriteria) if (ratingDraft.album[key] == null) ratingDraft.album[key] = 5;
  for (const id of album.trackIds) {
    ratingDraft.tracks[id] ||= {};
    for (const [key] of trackCriteria) if (ratingDraft.tracks[id][key] == null) ratingDraft.tracks[id][key] = 5;
    const track = byId.get(id);
    if (track.feat) ratingDraft.tracks[id].parts ||= Array.from({ length: 1 + track.feat.split(",").length }, (_, i) => ratingDraft.tracks[id].parts?.[i] ?? 5);
  }
  renderRating();
  showDialog($("#ratingPanel"));
}
function ratingRange(name, value, label) {
  return `<label class="rating-range"><span>${label}</span><output data-output-for="${name}">${value ?? 5}</output><input type="range" min="0" max="10" step="1" value="${value ?? 5}" data-rating-value="${name}"></label>`;
}
function ratingTrackCard(t, values = ratingDraft?.tracks[t.id] || {}) {
  const isFeat = t.feat && t.feat.split(",").length > 0;
  return `<article class="rating-track-card"><div class="rating-track-title"><span>${String(t.trackNumber).padStart(2, "0")}</span><div><strong>${esc(t.title)}</strong><small>${esc(t.artist)}${t.feat ? ` · feat. ${esc(t.feat)}` : ""}</small></div></div><div class="rating-criteria">${trackCriteria.map(([key, title, hint]) => ratingRange(`${t.id}.${key}`, values[key], `${title}<small>${hint}</small>`)).join("")}</div>${isFeat ? `<div class="feat-rating"><p>Оценка частей исполнителей</p><div class="feat-rating__grid"><div class="feat-person"><strong>${esc(t.artist)}</strong>${ratingRange(`${t.id}.parts.0`, values.parts?.[0], "")}</div>${t.feat.split(",").map((name, i) => `<div class="feat-person"><strong>${esc(name.trim())}</strong>${ratingRange(`${t.id}.parts.${i + 1}`, values.parts?.[i + 1], "")}</div>`).join("")}</div></div>` : ""}</article>`;
}
function startTrackRating(trackId) {
  const track = byId.get(trackId);
  if (!track) return;
  const previous = ratings.find((item) => item.albumId === track.albumId && item.voterId === voterId);
  let preferredUser = "";
  try { preferredUser = localStorage.getItem("pharmacy-inc-user") || ""; } catch { /* optional */ }
  const scores = JSON.parse(JSON.stringify(previous?.tracks?.[trackId] || {}));
  for (const [key] of trackCriteria) scores[key] ??= 5;
  if (track.feat) scores.parts ||= Array(1 + track.feat.split(",").length).fill(5);
  trackRatingDraft = { trackId, scores };
  $("#trackRatingTitle").textContent = track.title;
  $("#trackRatingCover").src = track.cover;
  $("#trackRatingCredits").textContent = `${track.artist}${track.feat ? ` · feat. ${track.feat}` : ""}${track.producer ? ` · prod by ${track.producer}` : ""}`;
  $("#trackRatingUser").value = previous?.user || preferredUser;
  $("#trackRatingCriteria").innerHTML = ratingTrackCard(track, scores);
  $("#trackRatingBody").scrollTop = 0;
  $$('[data-rating-value]', $("#trackRatingCriteria")).forEach((input) => input.oninput = () => {
    const [, key, sub] = input.dataset.ratingValue.split(".");
    if (key === "parts") scores.parts[Number(sub)] = Number(input.value);
    else scores[key] = Number(input.value);
    $(`[data-output-for="${CSS.escape(input.dataset.ratingValue)}"]`, $("#trackRatingCriteria")).value = input.value;
  });
  showDialog($("#trackRatingPanel"));
}
async function saveTrackRating() {
  if (!trackRatingDraft) return;
  const user = $("#trackRatingUser").value.trim();
  if (!user) { $("#trackRatingUser").focus(); toast("Введите ник, чтобы сохранить оценку", "error"); return; }
  const { trackId, scores } = trackRatingDraft;
  const track = byId.get(trackId);
  const index = ratings.findIndex((item) => item.albumId === track.albumId && item.voterId === voterId);
  const previous = ratings[index];
  const record = { albumId: track.albumId, voterId, user, album: previous?.album || {}, tracks: { ...previous?.tracks, [trackId]: scores }, top: previous?.top || [], best: previous?.best || "", updatedAt: new Date().toISOString() };
  if (index >= 0) ratings[index] = record; else ratings.push(record);
  let stored = false;
  try { localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings.filter((item) => item.voterId === voterId))); localStorage.setItem("pharmacy-inc-user", user); stored = true; } catch { /* keep the session rating */ }
  trackRatingDraft = null;
  $("#trackRatingPanel").close();
  renderTracks();
  if (supabaseReady) {
    try { await postPublicRating(record, trackId); toast("Оценка трека опубликована", "success"); }
    catch (error) { console.warn("Track rating upload failed", error); toast(stored ? "Оценка трека сохранена на устройстве, но не опубликована" : "Оценка трека осталась в этой вкладке; публикация недоступна", "error", 4800); }
  } else toast(stored ? "Оценка трека сохранена на этом устройстве" : "Оценка трека сохранена до закрытия вкладки", "success");
}
function renderRating() {
  if (!ratingDraft) return;
  const album = albumById.get(ratingDraft.albumId);
  const step = ratingDraft.step;
  const stepIndex = ratingSteps.indexOf(step);
  const stepChanged = $("#ratingPanel").dataset.step !== step;
  $("#ratingPanel").dataset.step = step;
  $("#ratingAlbumCover").src = album.cover;
  $("#ratingAlbumName").textContent = album.shortTitle || album.title.split(":")[0];
  $("#ratingAlbumMeta").textContent = `${album.trackIds.length} треков · ${album.year}`;
  $("#ratingSteps").innerHTML = ratingSteps.map((name, index) => `<li class="${index < stepIndex ? "is-done" : ""}"${index === stepIndex ? ' aria-current="step"' : ""}><span>${index < stepIndex ? Icons.check : String(index + 1).padStart(2, "0")}</span><b>${ratingStepsLabels[name]}</b></li>`).join("");
  $("#ratingProgress").textContent = `${ratingStepsLabels[step]} · шаг ${stepIndex + 1} из ${ratingSteps.length}`;
  $("#ratingBack").hidden = step === "identity";
  $("#ratingNext").textContent = step === "best" ? "Сохранить оценку" : "Продолжить";
  let body = "";
  if (step === "identity") body = `<div class="rating-intro rating-intro--identity"><span class="rating-mark">/10</span><p class="kicker">ТВОЙ ВЗГЛЯД НА АЛЬБОМ</p><h3>Каким ты его услышал?</h3><p>Звук, тексты, любимые моменты. Собери свою оценку и выбери пять треков, к которым хочется возвращаться.</p><label class="field-label">Как тебя представить?<input id="ratingUser" maxlength="32" autocomplete="nickname" value="${esc(ratingDraft.user)}" placeholder="Твой ник или псевдоним"></label><p class="rating-privacy">Этот ник будет виден рядом с твоей оценкой.</p></div>`;
  if (step === "album") body = `<div class="rating-intro rating-intro--compact"><img src="${album.cover}" alt="" width="72" height="72"><div><h3>${esc(album.title)}</h3><p>Оцени альбом целиком и его визуальный язык.</p></div></div><div class="rating-form">${albumCriteria.map(([key, title, hint]) => ratingRange(`album.${key}`, ratingDraft.album[key], `${title}<small>${hint}</small>`)).join("")}</div>`;
  if (step === "tracks") body = `<div class="rating-note">Каждый критерий — от 0 до 10. Для фитовых треков ниже появятся отдельные оценки частей исполнителей.</div><div class="rating-tracks">${album.trackIds.map((id) => ratingTrackCard(byId.get(id))).join("")}</div>`;
  if (step === "top") body = `<div class="rating-intro rating-intro--compact"><span class="rating-mark">TOP 5</span><div><h3>Расставь главные треки</h3><p>Нажимай на треки в нужном порядке. Используй стрелки, чтобы переставить их.</p></div></div><div class="top-slots">${Array.from({ length: 5 }, (_, i) => { const t = byId.get(ratingDraft.top[i]); return `<div class="top-slot"><span>${i + 1}</span><strong>${t ? esc(t.title) : "Выбери трек ниже"}</strong><div>${t ? `<button data-top-remove="${i}" aria-label="Убрать из топа">${Icons.close}</button><button data-top-up="${i}" aria-label="Поднять выше">${Icons.chevron}</button>` : ""}</div></div>`; }).join("")}</div><div class="top-candidates">${album.trackIds.map((id) => { const t = byId.get(id); const rank = ratingDraft.top.indexOf(id); return `<button class="top-candidate${rank >= 0 ? " is-picked" : ""}" data-top-track="${id}"><span>${rank >= 0 ? rank + 1 : String(t.trackNumber).padStart(2, "0")}</span><strong>${esc(t.title)}</strong>${rank >= 0 ? Icons.check : Icons.plus}</button>`; }).join("")}</div>`;
  if (step === "best") body = `<div class="rating-intro rating-intro--compact"><span class="rating-mark"># 1</span><div><h3>Один самый любимый</h3><p>Выбери трек, который для тебя стал главным на этом альбоме.</p></div></div><div class="best-picker">${album.trackIds.map((id) => `<button class="best-option${ratingDraft.best === id ? " is-selected" : ""}" data-best-track="${id}"><span>${String(byId.get(id).trackNumber).padStart(2, "0")}</span><strong>${esc(byId.get(id).title)}</strong><i>${ratingDraft.best === id ? Icons.check : Icons.chevron}</i></button>`).join("")}</div>`;
  $("#ratingBody").innerHTML = body;
  if (stepChanged) $("#ratingBody").scrollTop = 0;
  $$('[data-rating-value]', $("#ratingBody")).forEach((el) => {
    el.addEventListener("input", () => {
      const [scope, key, sub] = el.dataset.ratingValue.split(".");
      if (scope === "album") ratingDraft.album[key] = Number(el.value);
      else { ratingDraft.tracks[scope] ||= {}; if (key === "parts") { ratingDraft.tracks[scope].parts ||= []; ratingDraft.tracks[scope].parts[Number(sub)] = Number(el.value); } else ratingDraft.tracks[scope][key] = Number(el.value); }
      const output = $(`[data-output-for="${CSS.escape(el.dataset.ratingValue)}"]`); if (output) output.value = el.value;
    });
  });
  $$('[data-top-track]', $("#ratingBody")).forEach((el) => el.onclick = () => {
    const id = el.dataset.topTrack; const index = ratingDraft.top.indexOf(id);
    if (index >= 0) ratingDraft.top.splice(index, 1);
    else if (ratingDraft.top.length < 5) ratingDraft.top.push(id);
    else { toast("Пять мест уже заняты", "info"); return; }
    renderRating();
  });
  $$('[data-top-remove]', $("#ratingBody")).forEach((el) => el.onclick = () => { ratingDraft.top.splice(Number(el.dataset.topRemove), 1); renderRating(); });
  $$('[data-top-up]', $("#ratingBody")).forEach((el) => el.onclick = () => { const i = Number(el.dataset.topUp); if (i > 0) [ratingDraft.top[i - 1], ratingDraft.top[i]] = [ratingDraft.top[i], ratingDraft.top[i - 1]]; renderRating(); });
  $$('[data-best-track]', $("#ratingBody")).forEach((el) => el.onclick = () => { ratingDraft.best = el.dataset.bestTrack; renderRating(); });
}
async function saveRating() {
  const index = ratings.findIndex((x) => x.albumId === ratingDraft.albumId && x.voterId === ratingDraft.voterId);
  const record = { albumId: ratingDraft.albumId, voterId: ratingDraft.voterId, user: ratingDraft.user, album: ratingDraft.album, tracks: ratingDraft.tracks, top: ratingDraft.top, best: ratingDraft.best, updatedAt: new Date().toISOString() };
  if (index >= 0) ratings[index] = record; else ratings.push(record);
  try { localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings.filter((item) => item.voterId === voterId))); localStorage.setItem("pharmacy-inc-user", ratingDraft.user); } catch { /* optional */ }
  ratingDraft = null; $("#ratingPanel").close(); renderAlbums(); renderTracks();
  if (supabaseReady) {
    try {
      await postPublicRating(record);
      toast("Оценка опубликована", "success");
    } catch (error) {
      console.error("Rating upload failed", error);
      toast("Оценка сохранена на устройстве, но не опубликована", "error", 4800);
    }
  } else toast("Оценка сохранена на этом устройстве", "success");
}
async function ratingNext() {
  if (!ratingDraft) return;
  if (ratingDraft.step === "identity") { const user = $("#ratingUser")?.value.trim(); if (!user) { toast("Введите ник, чтобы продолжить", "error"); return; } ratingDraft.user = user; ratingDraft.step = "album"; }
  else if (ratingDraft.step === "album") ratingDraft.step = "tracks";
  else if (ratingDraft.step === "tracks") ratingDraft.step = "top";
  else if (ratingDraft.step === "top") { if (ratingDraft.top.length !== 5 || new Set(ratingDraft.top).size !== 5) { toast("Выбери пять разных треков", "error"); return; } ratingDraft.step = "best"; }
  else { if (!ratingDraft.best) { toast("Выбери главный трек", "error"); return; } await saveRating(); return; }
  renderRating();
}
function ratingBack() { const i = ratingSteps.indexOf(ratingDraft?.step); if (i > 0) { ratingDraft.step = ratingSteps[i - 1]; renderRating(); } }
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
  $("#npProducer").textContent = t.producer ? `prod by ${t.producer}` : "";
  $("#npProducer").hidden = !t.producer;
  $("#npArtist").textContent = `${t.artist}${t.feat ? ` · ${t.feat}` : ""}`;
  $("#npDetails").removeAttribute("aria-label");
  $("#npDetails").title = `Открыть текст песни: ${t.title}${t.producer ? ` · prod by ${t.producer}` : ""}`;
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
  if (kind === "track-ended") markListened(player.current());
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
  $("#releaseCountdown").innerHTML = `<span class="signal" aria-hidden="true"></span>12 декабря 2026`;
}

function markListened(t) {
  if (!t) return;
  listened[t.albumId] ||= [];
  if (!listened[t.albumId].includes(t.id)) listened[t.albumId].push(t.id);
  try { localStorage.setItem(LISTENED_KEY, JSON.stringify(listened)); } catch { /* optional */ }
  const album = albumById.get(t.albumId);
  if (album && album.trackIds.every((id) => listened[t.albumId]?.includes(id)) && !ratings.some((x) => x.albumId === t.albumId && x.voterId === voterId) && !ratingPromptsShown.has(t.albumId)) {
    ratingPromptsShown.add(t.albumId);
    setTimeout(() => { if (!ratingDraft && !$("dialog[open]")) toast("Альбом прослушан. Поделитесь впечатлениями в оценках", "success", 3800); }, 450);
  }
}

// Native dialogs handle Escape, focus trapping and focus restoration.
for (const dialog of $$("dialog")) {
  dialog.addEventListener("close", () => { if (dialog.id === "lyricsPanel") lyricRequest++; if (dialog.id === "ratingPanel") { ratingDraft = null; delete dialog.dataset.step; } if (dialog.id === "trackRatingPanel") trackRatingDraft = null; document.body.classList.toggle("has-dialog", !!$("dialog[open]")); });
  dialog.addEventListener("click", (e) => { if (e.target !== dialog) return; const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); });
}
$("#lyricsClose").onclick = () => $("#lyricsPanel").close();
$("#ratingClose").onclick = () => { ratingDraft = null; $("#ratingPanel").close(); };
$("#ratingNext").onclick = ratingNext;
$("#ratingBack").onclick = ratingBack;
$("#trackRatingClose").onclick = () => $("#trackRatingPanel").close();
$("#trackRatingCancel").onclick = () => $("#trackRatingPanel").close();
$("#trackRatingSave").onclick = saveTrackRating;
$("#ratingsBoardClose").onclick = () => $("#ratingsBoard").close();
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
function setSort(value) {
  if (!sortLabels[value]) return;
  sort = value;
  $("#sortToggle").innerHTML = `${sortLabels[value]} <span>${Icons.chevron}</span>`;
  $$('[data-sort-value]').forEach((button) => button.setAttribute("aria-checked", String(button.dataset.sortValue === value)));
  $("#sortMenu").hidden = true;
  $("#sortToggle").setAttribute("aria-expanded", "false");
  renderTracks(true);
}
$("#sortToggle").onclick = () => {
  const menu = $("#sortMenu"); menu.hidden = !menu.hidden;
  $("#sortToggle").setAttribute("aria-expanded", String(!menu.hidden));
};
$("#sortMenu").onclick = (e) => { const option = e.target.closest("[data-sort-value]"); if (option) setSort(option.dataset.sortValue); };
document.addEventListener("click", (e) => { if (!e.target.closest(".custom-select")) { $("#sortMenu").hidden = true; $("#sortToggle").setAttribute("aria-expanded", "false"); } });
$("#favoritesFilter").onclick = () => { onlyFavorites = !onlyFavorites; if (onlyFavorites) { activeAlbum = "all"; query = ""; $("#search").value = ""; } renderTracks(true); };
$("#playVisible").onclick = () => playList();
$("#shuffleVisible").onclick = () => playList(true);
document.addEventListener("click", async (e) => {
  const filter = e.target.closest("[data-filter]");
  if (filter) { activeAlbum = filter.dataset.filter; renderTracks(true); return; }
  const openRatings = e.target.closest("[data-open-ratings]");
  if (openRatings) { openRatingsBoard(openRatings.dataset.openRatings, openRatings.dataset.ratingTrack || ""); return; }
  const reset = e.target.closest("[data-reset]");
  if (reset) { onlyFavorites = false; setSort("order"); openAlbum("all", false); return; }
   const rateAlbum = e.target.closest("[data-rate-album]");
   if (rateAlbum) { startRating(rateAlbum.dataset.rateAlbum); return; }
   const albumPlay = e.target.closest("[data-play-album]");
   if (albumPlay) { const a = albumById.get(albumPlay.dataset.playAlbum); if (a) { openAlbum(a.id, false); if (player.shuffle) player.toggleShuffle(); await player.playTrack(a.trackIds[0], { contextIds: a.trackIds }); } return; }
   const open = e.target.closest("[data-open-album]") || e.target.closest(".album-card");
   if (open) { openAlbum(open.dataset.openAlbum || open.querySelector("[data-open-album]")?.dataset.openAlbum); return; }
  const cover = e.target.closest("[data-cover]");
  if (cover) { $("#lightboxImg").src = cover.dataset.cover; $("#lightboxCap").textContent = cover.dataset.cap; showDialog($("#lightbox")); return; }
  const row = e.target.closest("[data-track]");
  if (row) {
    const id = row.dataset.track, action = e.target.closest("[data-act]")?.dataset.act || "play";
    if (action === "favorite") toggleFavorite(id);
    else if (action === "queue") { player.addToQueue(id); toast(`В очереди: ${byId.get(id).title}`, "queue"); }
    else if (action === "lyrics") openLyrics(id);
    else if (action === "rate") startTrackRating(id);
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
ambientCursor();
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
