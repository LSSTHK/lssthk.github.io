import {
  clamp,
  findActiveLyric,
  formatBytes,
  formatDate,
  formatTime,
  getExtension,
  parseLrc,
  resolveAsset,
} from "./utils.js";

const FALLBACK_COVER = "./assets/img/cover-fallback.svg";
const STORAGE = {
  volume: "pixel-signal:volume",
  track: "pixel-signal:last-track",
  shuffle: "pixel-signal:shuffle",
  repeat: "pixel-signal:repeat",
};
const DEFAULT_VOLUME = 0.8;
const REPEAT_MODES = ["off", "all", "one"];
const REPEAT_LABELS = {
  off: "循环模式：关闭",
  all: "循环模式：列表循环",
  one: "循环模式：单曲循环",
};
const ABOUT_DEFAULTS = {
  title: "一颗小行星的自我介绍",
  text: "一颗由像素、8-bit 节拍和旧文件柜组成的小行星。这里没有推荐算法，只有站长觉得不错的声音和东西。",
  note: "公网内容与代码托管在 GitHub Pages，音乐和文件仅通过站长的本机后台更新。",
};

const $ = (id) => document.getElementById(id);
const el = (tag, className = "", text = null) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
};

const dom = {
  audio: $("audio"),
  playerCard: $("player-card"),
  playBtn: $("play-btn"),
  iconPlay: $("icon-play"),
  iconPause: $("icon-pause"),
  prevBtn: $("prev-btn"),
  nextBtn: $("next-btn"),
  shuffleBtn: $("shuffle-btn"),
  repeatBtn: $("repeat-btn"),
  muteBtn: $("mute-btn"),
  volumeRange: $("volume-range"),
  volumeValue: $("volume-value"),
  progress: $("progress"),
  timeCurrent: $("time-current"),
  timeTotal: $("time-total"),
  currentCover: $("current-cover"),
  currentTitle: $("current-title"),
  currentArtist: $("current-artist"),
  currentAlbum: $("current-album"),
  currentTags: $("current-tags"),
  currentFormat: $("current-format"),
  nowLabelText: $("now-label-text"),
  playerStatusText: $("player-status-text"),
  lyricsList: $("lyrics-list"),
  lyricsScroll: $("lyrics-scroll"),
  lyricsCount: $("lyrics-count"),
  trackList: $("track-list"),
  trackEmpty: $("track-empty"),
  trackSearch: $("track-search"),
  queueCount: $("queue-count"),
  fileFilters: $("file-filters"),
  fileSearch: $("file-search"),
  fileList: $("file-list"),
  fileEmpty: $("file-empty"),
  fileSummary: $("file-summary"),
  toast: $("toast"),
  autoplayPrompt: $("autoplay-prompt"),
  autoplayPromptText: $("autoplay-prompt-text"),
  loadError: $("load-error"),
  loadErrorText: $("load-error-text"),
  retryBtn: $("retry-btn"),
};

const state = {
  tracks: [],
  files: [],
  categories: new Map(),
  currentTrackId: null,
  isPlaying: false,
  shuffle: false,
  repeat: "all",
  isSeeking: false,
  lyrics: [],
  activeLyric: -1,
  trackQuery: "",
  fileQuery: "",
  fileCategory: "all",
  autoplayTrackId: "",
  autoplayPending: false,
};

let toastTimer = 0;
let lyricScrollFrame = 0;
let autoplayUnlockBound = false;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // 无痕浏览或禁用存储时，不影响正常播放。
  }
}

function storedVolumeLevel() {
  const raw = safeStorageGet(STORAGE.volume);
  if (raw === null || raw === "") return DEFAULT_VOLUME;
  const value = Number(raw);
  // 0 只代表当前会话静音，不当作下次打开站点的默认音量。
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : DEFAULT_VOLUME;
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  dom.toast.textContent = message;
  dom.toast.classList.add("is-visible");
  toastTimer = window.setTimeout(() => dom.toast.classList.remove("is-visible"), 3600);
}

function setText(id, value) {
  const node = $(id);
  if (node) node.textContent = value;
}

function categoryInfo(id) {
  return state.categories.get(id) || { id, label: id || "其他" };
}

function categoryTone(id) {
  const fixed = {
    guides: "cyan",
    documents: "yellow",
    images: "pink",
    software: "purple",
    archives: "orange",
    samples: "green",
    other: "cyan",
  };
  if (fixed[id]) return fixed[id];
  const tones = ["pink", "cyan", "purple", "green", "orange", "yellow"];
  let hash = 0;
  for (const char of String(id)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return tones[hash % tones.length];
}

function currentTrack() {
  return state.tracks.find((track) => track.id === state.currentTrackId) || null;
}

function getDuration() {
  if (Number.isFinite(dom.audio.duration) && dom.audio.duration > 0) return dom.audio.duration;
  const track = currentTrack();
  const stored = Number(track?.duration);
  return Number.isFinite(stored) && stored > 0 ? stored : 0;
}

function setRangeProgress(input, percent) {
  input.style.setProperty("--progress", `${clamp(percent, 0, 100)}%`);
}

/* ------------------------------------------------------------------ data loading */

async function loadLibrary() {
  state.autoplayPending = false;
  dom.autoplayPrompt.classList.add("hidden");
  dom.loadError.classList.add("hidden");
  dom.trackEmpty.classList.add("hidden");
  dom.fileEmpty.classList.add("hidden");
  dom.fileSummary.textContent = "正在读取文件柜…";
  dom.trackList.replaceChildren();
  dom.fileList.replaceChildren();
  for (let index = 0; index < 3; index += 1) {
    dom.trackList.append(el("div", "skeleton-row"));
  }
  for (let index = 0; index < 2; index += 1) {
    dom.fileList.append(el("div", "skeleton-row file-skeleton"));
  }

  try {
    const response = await fetch("./data/library.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || typeof data !== "object") throw new Error("站点清单格式不正确");

    state.tracks = Array.isArray(data.tracks)
      ? data.tracks.filter((track) => track && typeof track.id === "string" && typeof track.src === "string" && track.src)
      : [];
    state.files = Array.isArray(data.files)
      ? data.files.filter((file) => file && typeof file.id === "string" && typeof file.path === "string" && file.path)
      : [];
    state.categories = new Map(
      (Array.isArray(data.categories) ? data.categories : [])
        .filter((category) => category && typeof category.id === "string")
        .map((category) => [category.id, { id: category.id, label: String(category.label || category.id) }]),
    );

    applySiteInfo(data);
    renderFileFilters();
    renderFiles();
    renderTrackList();
    restorePreferences();
  } catch (error) {
    console.error("加载站点清单失败", error);
    dom.trackList.replaceChildren();
    dom.fileList.replaceChildren();
    dom.fileSummary.textContent = "文件柜暂时无法读取";
    dom.loadErrorText.textContent = `没有读到站点档案（${error.message || "未知错误"}）。请检查网络后重试。`;
    dom.loadError.classList.remove("hidden");
    dom.loadError.scrollIntoView({ block: "center" });
  }
}

function applySiteInfo(data) {
  const site = data.site && typeof data.site === "object" ? data.site : {};
  state.autoplayTrackId = String(site.autoplayTrackId || "").trim();
  const name = String(site.name || "LSSTHK 的像素信号站");
  document.title = name;
  document.querySelector('meta[name="description"]')?.setAttribute(
    "content",
    String(site.description || site.tagline || "个人音乐与文件小站"),
  );
  setText("site-name", name);
  setText("brand-name", name);
  setText("hero-kicker", site.kicker || "PIXEL SIGNAL STATION");
  setText(
    "site-tagline",
    site.tagline || "把喜欢的声音和文件，收进一颗会发光的小行星。",
  );
  setText(
    "site-description",
    site.description || "这里是个人音乐与文件小站：听一首 8-bit 小曲，或者翻开文件柜，带走一份有趣的存档。",
  );
  setText("footer-text", site.footer || "Built with pixels & love");
  setText("about-owner", site.owner || "LSSTHK");
  const aboutText = String(site.aboutText ?? ABOUT_DEFAULTS.text);
  const aboutNote = String(site.aboutNote ?? ABOUT_DEFAULTS.note);
  setText("about-title", String(site.aboutTitle || ABOUT_DEFAULTS.title));
  setText("about-text", aboutText);
  setText("about-note", aboutNote);
  $("about-text").classList.toggle("hidden", !aboutText.trim());
  $("about-note").classList.toggle("hidden", !aboutNote.trim());
  setText("last-updated", formatDate(data.updatedAt));

  const archiveBytes =
    state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0) +
    state.tracks.reduce((sum, track) => sum + (Number(track.size) || 0), 0);
  setText("stat-tracks", pad2(state.tracks.length));
  setText("stat-files", pad2(state.files.length));
  setText("stat-size", formatBytes(archiveBytes));

  const initialTrack =
    state.tracks.find((track) => track.id === state.autoplayTrackId) ||
    state.tracks.find((track) => track.featured) ||
    state.tracks[0] ||
    null;
  if (initialTrack) {
    dom.currentCover.src = resolveAsset(initialTrack.cover, FALLBACK_COVER);
    dom.currentCover.alt = `${initialTrack.title || "歌曲"} 的封面`;
    updateHeroArt(initialTrack);
  }
}

/* ------------------------------------------------------------------ files */

function visibleFiles() {
  const query = state.fileQuery.trim().toLowerCase();
  return [...state.files]
    .sort((left, right) => {
      const a = Date.parse(left.updatedAt || "") || 0;
      const b = Date.parse(right.updatedAt || "") || 0;
      return b - a;
    })
    .filter((file) => {
      if (state.fileCategory !== "all" && file.category !== state.fileCategory) return false;
      if (!query) return true;
      const haystack = [
        file.title,
        file.description,
        file.path,
        categoryInfo(file.category).label,
        getExtension(file.path),
      ]
        .map((part) => String(part || "").toLowerCase())
        .join(" ");
      return haystack.includes(query);
    });
}

function renderFileFilters() {
  dom.fileFilters.replaceChildren();
  const usedCategories = new Set(state.files.map((file) => file.category || "other"));
  const chips = [{ id: "all", label: "全部" }];
  for (const [id, info] of state.categories) {
    if (usedCategories.has(id)) chips.push({ id, label: info.label });
  }
  for (const id of usedCategories) {
    if (!state.categories.has(id)) chips.push({ id, label: id || "其他" });
  }
  if (!chips.some((chip) => chip.id === state.fileCategory)) state.fileCategory = "all";

  for (const chip of chips) {
    const button = el("button", "filter-chip", chip.label);
    button.type = "button";
    button.dataset.category = chip.id;
    button.setAttribute("aria-pressed", String(state.fileCategory === chip.id));
    dom.fileFilters.append(button);
  }
}

function renderFiles() {
  const files = visibleFiles();
  const fragment = document.createDocumentFragment();

  for (const file of files) {
    const row = el("article", "file-row");
    const tone = categoryTone(file.category);
    const badge = el("div", `file-badge tone-${tone}`);
    const extension = getExtension(file.path);
    badge.append(el("span", "", extension ? extension.slice(0, 4).toUpperCase() : "FILE"));
    badge.setAttribute("aria-hidden", "true");

    const info = el("div", "file-info");
    const titleLine = el("div", "file-title-line");
    titleLine.append(
      el("h3", "file-title", String(file.title || file.path.split("/").pop() || "未命名文件")),
      el("span", "file-cat", categoryInfo(file.category).label),
    );
    info.append(titleLine);
    if (file.description) info.append(el("p", "file-desc", String(file.description)));
    const meta = el("div", "file-meta");
    meta.append(el("span", "", formatBytes(file.size)));
    if (file.updatedAt) meta.append(el("span", "", `更新于 ${formatDate(file.updatedAt)}`));
    if (extension) meta.append(el("span", "", `.${extension}`));
    info.append(meta);

    const link = el("a", "download-link", "↓ 下载");
    link.href = resolveAsset(file.path);
    link.setAttribute("download", file.path.split("/").pop() || "download");
    link.setAttribute("aria-label", `下载 ${file.title || file.path.split("/").pop() || "文件"}`);
    row.append(badge, info, link);
    fragment.append(row);
  }

  dom.fileList.replaceChildren(fragment);
  dom.fileEmpty.classList.toggle("hidden", files.length > 0);

  const totalBytes = state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  if (state.fileQuery.trim() || state.fileCategory !== "all") {
    dom.fileSummary.textContent = `找到 ${files.length} 个文件 / 文件柜共 ${state.files.length} 个 · ${formatBytes(totalBytes)}`;
  } else {
    dom.fileSummary.textContent = `文件柜里共有 ${state.files.length} 个文件 · 总体积 ${formatBytes(totalBytes)}`;
  }
}

/* ------------------------------------------------------------------ track list */

function visibleTracks() {
  const query = state.trackQuery.trim().toLowerCase();
  if (!query) return state.tracks;
  return state.tracks.filter((track) => {
    const haystack = [track.title, track.artist, track.album, ...(Array.isArray(track.tags) ? track.tags : [])]
      .map((part) => String(part || "").toLowerCase())
      .join(" ");
    return haystack.includes(query);
  });
}

function coverFallbackHandler(image) {
  image.addEventListener("error", () => {
    const fallback = resolveAsset(FALLBACK_COVER);
    if (fallback && image.src !== fallback) image.src = fallback;
  });
}

function renderTrackList() {
  const tracks = visibleTracks();
  const fragment = document.createDocumentFragment();

  tracks.forEach((track, index) => {
    const item = el("div", "track-item");
    item.setAttribute("role", "listitem");
    const button = el("button", "track-row");
    button.type = "button";
    button.dataset.trackId = track.id;
    const title = String(track.title || "未命名曲目");
    const artist = String(track.artist || "未知艺术家");
    button.setAttribute("aria-label", `播放 ${title} - ${artist}`);

    const num = el("span", "track-num", pad2(state.tracks.indexOf(track) + 1));
    const eq = el("span", "track-eq");
    eq.setAttribute("aria-hidden", "true");
    for (let bar = 0; bar < 3; bar += 1) eq.append(el("i"));

    const image = el("img", "track-thumb");
    image.src = resolveAsset(track.cover, FALLBACK_COVER);
    image.alt = "";
    image.width = 48;
    image.height = 48;
    image.loading = "lazy";
    coverFallbackHandler(image);

    const main = el("span", "track-main");
    main.append(el("span", "track-title", title), el("span", "track-artist", artist));
    const side = el("span", "track-side");
    side.append(el("span", "track-duration", formatTime(track.duration)));
    const firstTag = Array.isArray(track.tags) && track.tags.length ? String(track.tags[0]) : getExtension(track.src).toUpperCase();
    if (firstTag) side.append(el("span", "track-tag", firstTag));

    button.append(num, eq, image, main, side);
    item.append(button);
    fragment.append(item);
  });

  dom.trackList.replaceChildren(fragment);
  dom.trackEmpty.classList.toggle("hidden", tracks.length > 0);
  dom.queueCount.textContent = state.trackQuery.trim()
    ? `${pad2(tracks.length)}/${pad2(state.tracks.length)}`
    : pad2(state.tracks.length);
  syncTrackRows();
}

function syncTrackRows() {
  for (const button of dom.trackList.querySelectorAll("[data-track-id]")) {
    const isCurrent = button.dataset.trackId === state.currentTrackId;
    button.classList.toggle("is-current", isCurrent);
    button.classList.toggle("is-playing", isCurrent && state.isPlaying);
    if (isCurrent) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
}

function updateTrackDuration(trackId, duration) {
  const track = state.tracks.find((item) => item.id === trackId);
  if (!track || !Number.isFinite(duration) || duration <= 0) return;
  track.duration = duration;
  for (const button of dom.trackList.querySelectorAll("[data-track-id]")) {
    if (button.dataset.trackId !== trackId) continue;
    const durationLabel = button.querySelector(".track-duration");
    if (durationLabel) durationLabel.textContent = formatTime(duration);
  }
}

/* ------------------------------------------------------------------ playback */

function setControlAvailability(enabled) {
  for (const button of [
    dom.playBtn,
    dom.prevBtn,
    dom.nextBtn,
    dom.shuffleBtn,
    dom.repeatBtn,
    dom.muteBtn,
  ]) {
    button.disabled = !enabled;
  }
  dom.progress.disabled = !enabled;
  dom.volumeRange.disabled = !enabled;
}

function renderEmptyPlayer() {
  state.currentTrackId = null;
  state.isPlaying = false;
  state.lyrics = [];
  state.activeLyric = -1;
  dom.audio.removeAttribute("src");
  dom.audio.load();
  dom.currentTitle.textContent = "这里还没有歌曲";
  dom.currentArtist.textContent = "去本机管理后台的音乐页上传第一首歌吧。";
  dom.currentAlbum.textContent = "";
  dom.currentTags.replaceChildren();
  dom.currentCover.src = resolveAsset(FALLBACK_COVER);
  dom.currentCover.alt = "默认封面";
  dom.currentFormat.textContent = "NO SIGNAL";
  dom.lyricsList.replaceChildren(el("li", "lyrics-empty", "还没有歌词。"));
  dom.lyricsCount.textContent = "--";
  dom.timeCurrent.textContent = "00:00";
  dom.timeTotal.textContent = "00:00";
  dom.progress.value = "0";
  setRangeProgress(dom.progress, 0);
  updateHeroArt(null);
  setControlAvailability(false);
  updatePlaybackUI();
  syncTrackRows();
}

function updateHeroArt(track) {
  const heroCover = $("hero-cover");
  if (!heroCover) return;
  if (track) {
    heroCover.src = resolveAsset(track.cover, FALLBACK_COVER);
    setText("hero-track-label", String(track.title || "NOW PLAYING").toUpperCase());
  } else {
    heroCover.src = resolveAsset(FALLBACK_COVER);
    setText("hero-track-label", "NO SIGNAL");
  }
}

function renderLyrics(track) {
  state.lyrics = parseLrc(track?.lyrics || "");
  state.activeLyric = -1;
  dom.lyricsList.replaceChildren();
  if (state.lyrics.length === 0) {
    dom.lyricsList.append(el("li", "lyrics-empty", "这首歌还没有歌词，放松听就好。"));
    dom.lyricsCount.textContent = "NO LYRIC";
    dom.lyricsScroll.scrollTop = 0;
    return;
  }
  state.lyrics.forEach((line, index) => {
    const item = el("li", "", line.text);
    item.dataset.lyricIndex = String(index);
    dom.lyricsList.append(item);
  });
  dom.lyricsCount.textContent = `${pad2(state.lyrics.length)} LINES`;
  dom.lyricsScroll.scrollTop = 0;
  updateActiveLyric();
}

function scrollLyricIntoView(item) {
  if (!item || !dom.lyricsScroll) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const itemRect = item.getBoundingClientRect();
  const scrollRect = dom.lyricsScroll.getBoundingClientRect();
  const targetTop = dom.lyricsScroll.scrollTop + (itemRect.top - scrollRect.top) - dom.lyricsScroll.clientHeight / 2 + itemRect.height / 2;
  dom.lyricsScroll.scrollTo({ top: Math.max(0, targetTop), behavior: reduceMotion ? "auto" : "smooth" });
}

function updateActiveLyric(force = false) {
  const index = findActiveLyric(state.lyrics, dom.audio.currentTime || 0);
  if (!force && index === state.activeLyric) return;
  state.activeLyric = index;
  const items = dom.lyricsList.children;
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex];
    const line = state.lyrics[itemIndex];
    const isTimed = Boolean(line && line.time !== null);
    item.classList.toggle("is-active", itemIndex === index);
    item.classList.toggle("is-past", isTimed && index >= 0 && itemIndex < index);
  }
  if (index >= 0 && items[index]) {
    window.cancelAnimationFrame(lyricScrollFrame);
    lyricScrollFrame = window.requestAnimationFrame(() => scrollLyricIntoView(items[index]));
  }
}

function updatePlaybackUI() {
  const track = currentTrack();
  const autoplayPending = !state.isPlaying && state.autoplayPending;
  dom.playerCard.classList.toggle("is-playing", state.isPlaying);
  dom.iconPlay.classList.toggle("hidden", state.isPlaying);
  dom.iconPause.classList.toggle("hidden", !state.isPlaying);
  dom.playBtn.setAttribute("aria-label", state.isPlaying ? "暂停" : "播放");
  dom.playBtn.title = state.isPlaying ? "暂停" : "播放";
  dom.nowLabelText.textContent = state.isPlaying
    ? "NOW PLAYING"
    : autoplayPending
      ? "TAP TO PLAY"
      : track
        ? "PAUSED // READY"
        : "READY TO PLAY";
  dom.playerStatusText.textContent = state.isPlaying
    ? "信号传输中 · 点击暂停"
    : autoplayPending
      ? "浏览器限制了自动播放 · 点一下页面或下方提示条开始"
      : track
        ? "已暂停 · 点击继续"
        : "播放引擎待命中";
  dom.autoplayPrompt.classList.toggle("hidden", !autoplayPending);
  if (autoplayPending) {
    const title = track?.title ? `《${track.title}》` : "";
    dom.autoplayPromptText.textContent = `点一下，开始播放${title}`;
  }
  syncTrackRows();
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = state.isPlaying ? "playing" : "paused";
  }
}

function updatePlayerInfo(track) {
  dom.currentTitle.textContent = String(track.title || "未命名曲目");
  dom.currentArtist.textContent = String(track.artist || "未知艺术家");
  dom.currentAlbum.textContent = track.album ? `ALBUM // ${track.album}` : "";
  dom.currentCode = "";
  dom.currentTags.replaceChildren(
    ...(Array.isArray(track.tags) ? track.tags : [])
      .filter(Boolean)
      .slice(0, 4)
      .map((tag) => el("span", "tag", String(tag))),
  );
  dom.currentFormat.textContent = (getExtension(track.src) || "AUDIO").toUpperCase();
  dom.currentCover.src = resolveAsset(track.cover, FALLBACK_COVER);
  dom.currentCover.alt = `${track.title || "歌曲"} 的封面`;
  dom.timeCurrent.textContent = "00:00";
  dom.timeTotal.textContent = formatTime(track.duration);
  dom.progress.value = "0";
  setRangeProgress(dom.progress, 0);
  updateHeroArt(track);
}

function updateMediaMetadata(track) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  const cover = resolveAsset(track.cover, FALLBACK_COVER);
  const extension = getExtension(track.cover);
  const mime = extension === "svg" ? "image/svg+xml" : extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : extension === "gif" ? "image/gif" : "image/jpeg";
  navigator.mediaSession.metadata = new MediaMetadata({
    title: String(track.title || ""),
    artist: String(track.artist || ""),
    album: String(track.album || ""),
    artwork: cover ? [{ src: cover, sizes: "512x512", type: mime }] : [],
  });
}

function selectTrack(trackId, autoplay = true) {
  const track = state.tracks.find((item) => item.id === trackId);
  if (!track) return;
  if (state.currentTrackId === trackId) {
    if (autoplay) playAudio();
    return;
  }

  state.currentTrackId = track.id;
  state.lyrics = [];
  state.activeLyric = -1;
  dom.audio.src = resolveAsset(track.src);
  dom.audio.load();
  setControlAvailability(true);
  updatePlayerInfo(track);
  renderLyrics(track);
  updateMediaMetadata(track);
  syncTrackRows();
  safeStorageSet(STORAGE.track, track.id);

  if (autoplay) playAudio();
  else updatePlaybackUI();
}

function playAudio() {
  state.autoplayPending = false;
  if (!currentTrack()) {
    if (state.tracks.length > 0) selectTrack(state.tracks[0].id, true);
    else showToast("还没有可播放的歌曲，请先去本机后台添加音乐。");
    return;
  }
  const playPromise = dom.audio.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch((error) => {
      if (error?.name === "AbortError") return;
      console.error("播放失败", error);
      state.isPlaying = false;
      updatePlaybackUI();
      showToast("无法播放这首歌曲：文件可能不存在，或浏览器不支持这种音频格式。");
    });
  }
}

function bindAutoplayUnlock() {
  if (autoplayUnlockBound) return;
  autoplayUnlockBound = true;
  const resumeOnGesture = (event) => {
    if (!state.autoplayPending) return;
    if (event.type === "keydown" && event.code === "Space") return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("button, a, input, textarea, select, [contenteditable='true'], [role='button']")
    ) {
      return;
    }
    playAudio();
  };
  document.addEventListener("pointerdown", resumeOnGesture, { capture: true });
  document.addEventListener("keydown", resumeOnGesture, { capture: true });
}

function attemptAutoplay() {
  if (!state.autoplayTrackId) return;
  const track = currentTrack();
  if (!track || track.id !== state.autoplayTrackId) return;
  let playPromise;
  try {
    playPromise = dom.audio.play();
  } catch (error) {
    playPromise = Promise.reject(error);
  }
  if (!playPromise || typeof playPromise.catch !== "function") return;
  playPromise.catch((error) => {
    if (error?.name === "AbortError") return;
    state.isPlaying = false;
    if (error?.name === "NotAllowedError") {
      state.autoplayPending = true;
      updatePlaybackUI();
      bindAutoplayUnlock();
      return;
    }
    updatePlaybackUI();
    showToast("自动播放失败：请点击播放按钮重试。");
  });
}

function togglePlayback() {
  if (!currentTrack()) {
    playAudio();
    return;
  }
  if (dom.audio.paused) playAudio();
  else dom.audio.pause();
}

function currentIndex() {
  return state.tracks.findIndex((track) => track.id === state.currentTrackId);
}

function randomOtherIndex() {
  if (state.tracks.length <= 1) return currentIndex();
  let index = currentIndex();
  while (index === currentIndex()) index = Math.floor(Math.random() * state.tracks.length);
  return index;
}

function playByIndex(index) {
  const track = state.tracks[index];
  if (track) selectTrack(track.id, true);
}

function playNext({ automatic = false } = {}) {
  if (state.tracks.length === 0) return;
  if (automatic && state.repeat === "one") {
    dom.audio.currentTime = 0;
    playAudio();
    return;
  }
  if (state.shuffle) {
    playByIndex(randomOtherIndex());
    return;
  }
  const index = currentIndex();
  const nextIndex = index + 1;
  if (nextIndex < state.tracks.length) {
    playByIndex(nextIndex);
    return;
  }
  if (!automatic || state.repeat === "all") {
    playByIndex(0);
    return;
  }
  dom.audio.pause();
  dom.audio.currentTime = 0;
  updateProgressUI();
  updatePlaybackUI();
}

function playPrevious() {
  if (state.tracks.length === 0) return;
  if (dom.audio.currentTime > 3) {
    dom.audio.currentTime = 0;
    updateProgressUI();
    updateActiveLyric(true);
    return;
  }
  if (state.shuffle) {
    playByIndex(randomOtherIndex());
    return;
  }
  const index = currentIndex();
  playByIndex(index <= 0 ? state.tracks.length - 1 : index - 1);
}

function handleEnded() {
  playNext({ automatic: true });
}

function updateProgressUI() {
  const duration = getDuration();
  const current = Number.isFinite(dom.audio.currentTime) ? dom.audio.currentTime : 0;
  const ratio = duration > 0 ? clamp(current / duration, 0, 1) : 0;
  dom.progress.value = String(Math.round(ratio * 1000));
  setRangeProgress(dom.progress, ratio * 100);
  dom.timeCurrent.textContent = formatTime(current);
  dom.timeTotal.textContent = formatTime(duration);
  if (!state.isSeeking) updateActiveLyric();
}

function updateVolumeUI() {
  const muted = dom.audio.muted || dom.audio.volume === 0;
  dom.volumeRange.value = String(Math.round(clamp(muted ? 0 : dom.audio.volume * 100, 0, 100)));
  setRangeProgress(dom.volumeRange, muted ? 0 : dom.audio.volume * 100);
  dom.volumeValue.textContent = muted ? "MUTE" : `${Math.round(dom.audio.volume * 100)}%`;
  dom.muteBtn.setAttribute("aria-pressed", String(muted));
  dom.muteBtn.setAttribute("aria-label", muted ? "取消静音" : "静音");
  dom.muteBtn.title = muted ? "取消静音" : "静音";
}

function setVolume(percent, { persist = true } = {}) {
  const value = clamp(Number(percent) / 100, 0, 1);
  dom.audio.volume = value;
  dom.audio.muted = value === 0;
  if (persist && value > 0) safeStorageSet(STORAGE.volume, value.toFixed(2));
  updateVolumeUI();
}

function toggleMute() {
  if (dom.audio.muted || dom.audio.volume === 0) {
    dom.audio.muted = false;
    if (dom.audio.volume === 0) {
      const restored = storedVolumeLevel();
      dom.audio.volume = restored;
      safeStorageSet(STORAGE.volume, restored.toFixed(2));
    }
  } else {
    dom.audio.muted = true;
  }
  updateVolumeUI();
}

function updateRepeatButton() {
  dom.repeatBtn.setAttribute("aria-pressed", String(state.repeat !== "off"));
  dom.repeatBtn.setAttribute("aria-label", REPEAT_LABELS[state.repeat]);
  dom.repeatBtn.title = REPEAT_LABELS[state.repeat];
  dom.repeatBtn.classList.toggle("is-one", state.repeat === "one");
}

function cycleRepeat() {
  const next = (REPEAT_MODES.indexOf(state.repeat) + 1) % REPEAT_MODES.length;
  state.repeat = REPEAT_MODES[next];
  safeStorageSet(STORAGE.repeat, state.repeat);
  updateRepeatButton();
  showToast(REPEAT_LABELS[state.repeat]);
}

function updateShuffleButton() {
  dom.shuffleBtn.setAttribute("aria-pressed", String(state.shuffle));
  dom.shuffleBtn.title = state.shuffle ? "随机播放：开" : "随机播放：关";
}

function toggleShuffle() {
  state.shuffle = !state.shuffle;
  safeStorageSet(STORAGE.shuffle, state.shuffle ? "1" : "0");
  updateShuffleButton();
  showToast(state.shuffle ? "随机播放已开启" : "随机播放已关闭");
}

function restorePreferences() {
  state.autoplayPending = false;
  const volume = storedVolumeLevel();
  dom.audio.volume = volume;
  dom.audio.muted = volume === 0;

  const storedRepeat = safeStorageGet(STORAGE.repeat);
  state.repeat = REPEAT_MODES.includes(storedRepeat) ? storedRepeat : "all";
  state.shuffle = safeStorageGet(STORAGE.shuffle) === "1";
  updateRepeatButton();
  updateShuffleButton();
  updateVolumeUI();

  const lastTrackId = safeStorageGet(STORAGE.track);
  const savedTrack = state.tracks.find((track) => track.id === lastTrackId);
  const autoplayTrack = state.autoplayTrackId
    ? state.tracks.find((track) => track.id === state.autoplayTrackId)
    : null;
  const preferredTrack =
    autoplayTrack || savedTrack || state.tracks.find((track) => track.featured) || state.tracks[0];
  if (preferredTrack) {
    selectTrack(preferredTrack.id, false);
    if (autoplayTrack) attemptAutoplay();
  } else {
    renderEmptyPlayer();
  }
}

/* ------------------------------------------------------------------ media session */

function setupMediaSession() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler("play", () => playAudio());
    navigator.mediaSession.setActionHandler("pause", () => dom.audio.pause());
    navigator.mediaSession.setActionHandler("previoustrack", () => playPrevious());
    navigator.mediaSession.setActionHandler("nexttrack", () => playNext());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (typeof details.seekTime === "number") {
        dom.audio.currentTime = details.seekTime;
        updateProgressUI();
      }
    });
    navigator.mediaSession.setActionHandler("seekbackward", () => {
      dom.audio.currentTime = Math.max(0, dom.audio.currentTime - 10);
    });
    navigator.mediaSession.setActionHandler("seekforward", () => {
      dom.audio.currentTime = Math.min(getDuration(), dom.audio.currentTime + 10);
    });
  } catch {
    // 部分浏览器只支持一部分 Media Session 动作。
  }
}

/* ------------------------------------------------------------------ events */

function bindAudioEvents() {
  dom.audio.addEventListener("play", () => {
    state.isPlaying = true;
    state.autoplayPending = false;
    updatePlaybackUI();
  });
  dom.audio.addEventListener("pause", () => {
    state.isPlaying = false;
    updatePlaybackUI();
  });
  dom.audio.addEventListener("loadedmetadata", () => {
    if (state.currentTrackId) {
      updateTrackDuration(state.currentTrackId, dom.audio.duration);
    }
    updateProgressUI();
  });
  dom.audio.addEventListener("durationchange", updateProgressUI);
  dom.audio.addEventListener("timeupdate", updateProgressUI);
  dom.audio.addEventListener("ended", handleEnded);
  dom.audio.addEventListener("waiting", () => {
    if (currentTrack()) dom.playerStatusText.textContent = "缓冲中… 信号正在赶来";
  });
  dom.audio.addEventListener("playing", () => {
    if (currentTrack()) dom.playerStatusText.textContent = "信号传输中 · 点击暂停";
  });
  dom.audio.addEventListener("canplay", () => {
    if (!state.isPlaying && !state.autoplayPending && currentTrack()) {
      dom.playerStatusText.textContent = "已暂停 · 点击继续";
    }
  });
  dom.audio.addEventListener("error", () => {
    if (!state.currentTrackId) return;
    state.isPlaying = false;
    updatePlaybackUI();
    showToast("音频加载失败：文件可能不存在，或者浏览器不支持这种格式。");
  });
}

function bindUiEvents() {
  dom.playBtn.addEventListener("click", togglePlayback);
  dom.prevBtn.addEventListener("click", playPrevious);
  dom.nextBtn.addEventListener("click", () => playNext());
  dom.shuffleBtn.addEventListener("click", toggleShuffle);
  dom.repeatBtn.addEventListener("click", cycleRepeat);
  dom.muteBtn.addEventListener("click", toggleMute);
  dom.autoplayPrompt.addEventListener("click", () => {
    if (state.autoplayPending) playAudio();
  });
  dom.volumeRange.addEventListener("input", () => setVolume(dom.volumeRange.value));

  dom.progress.addEventListener("input", () => {
    state.isSeeking = true;
    const duration = getDuration();
    const percent = Number(dom.progress.value) / 10;
    setRangeProgress(dom.progress, percent);
    dom.timeCurrent.textContent = formatTime((duration * Number(dom.progress.value)) / 1000);
  });
  dom.progress.addEventListener("change", () => {
    const duration = getDuration();
    if (duration > 0) dom.audio.currentTime = (duration * Number(dom.progress.value)) / 1000;
    state.isSeeking = false;
    updateProgressUI();
  });
  dom.progress.addEventListener("pointerup", () => {
    state.isSeeking = false;
  });

  dom.trackList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-track-id]");
    if (!button || !dom.trackList.contains(button)) return;
    selectTrack(button.dataset.trackId, true);
  });
  dom.trackSearch.addEventListener("input", () => {
    state.trackQuery = dom.trackSearch.value;
    renderTrackList();
  });

  dom.fileSearch.addEventListener("input", () => {
    state.fileQuery = dom.fileSearch.value;
    renderFiles();
  });
  dom.fileFilters.addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button || !dom.fileFilters.contains(button)) return;
    state.fileCategory = button.dataset.category;
    for (const chip of dom.fileFilters.querySelectorAll("[data-category]")) {
      chip.setAttribute("aria-pressed", String(chip.dataset.category === state.fileCategory));
    }
    renderFiles();
  });

  dom.retryBtn.addEventListener("click", loadLibrary);
  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space") return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, button, a, select, [contenteditable='true']")) return;
    event.preventDefault();
    togglePlayback();
  });
}

async function init() {
  bindAudioEvents();
  bindUiEvents();
  setupMediaSession();
  updateRepeatButton();
  updateShuffleButton();
  await loadLibrary();
}

init();
