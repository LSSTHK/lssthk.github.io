export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function formatTime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "00:00";
  const total = Math.floor(value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (part) => String(part).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "--";
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[index]}`;
}

export function formatDate(value) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

/**
 * 解析 LRC 歌词。支持一行多个时间戳、[offset:毫秒] 和没有时间戳的纯文本。
 * 返回 [{ time: number | null, text: string }]。
 */
export function parseLrc(rawText) {
  const text = String(rawText ?? "").replace(/\r\n?/g, "\n");
  const timed = [];
  const plain = [];
  let offsetSeconds = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    const offsetMatch = line.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offsetMatch) {
      offsetSeconds = Number(offsetMatch[1]) / 1000;
      continue;
    }

    const timeTags = [...line.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const content = line.replace(/\[[^\]]*\]/g, "").trim();
    if (timeTags.length > 0) {
      if (!content) continue;
      for (const tag of timeTags) {
        const minutes = Number(tag[1]);
        const seconds = Number(tag[2]);
        const fraction = tag[3] ? Number(`0.${tag[3]}`) : 0;
        const time = Math.max(0, Math.round((minutes * 60 + seconds + fraction - offsetSeconds) * 1000) / 1000);
        timed.push({ time, text: content });
      }
    } else if (content && !/^\[[a-z]+:.*\]$/i.test(line)) {
      plain.push({ time: null, text: content });
    }
  }

  if (timed.length > 0) {
    timed.sort((left, right) => left.time - right.time);
    return timed;
  }
  return plain;
}

export function findActiveLyric(lines, currentTime) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  if (lines.every((line) => line.time === null)) return -1;
  let active = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const time = lines[index].time;
    if (time === null) continue;
    if (time <= currentTime + 0.05) active = index;
    else break;
  }
  return active;
}

export function getExtension(path) {
  const clean = String(path ?? "").split(/[?#]/)[0];
  const filename = clean.split("/").pop() ?? "";
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return "";
  return filename.slice(dot + 1).toLowerCase();
}

export function resolveAsset(path, fallback = "") {
  const candidate = String(path || fallback || "").trim();
  if (!candidate) return "";
  try {
    const url = new URL(candidate, document.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.href;
  } catch {
    return "";
  }
}
