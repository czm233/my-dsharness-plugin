window.__ModuleLoader__.load({ id: "@local/czm-dsh-game-studio", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject,
  liveShare: () => liveShare,
  parseStudioAddress: () => parseStudioAddress,
  publishState: () => publishState,
  studioAddress: () => studioAddress
});
module.exports = __toCommonJS(index_exports);
var import_react = require("react");

// src/client/feed.ts
var SOURCES_STORAGE_KEY = "czm-dsh-game-studio:sources:v1";
var FEED_CACHE_STORAGE_KEY = "czm-dsh-game-studio:feed-cache:v1";
var WORKSPACE_SOURCES_FILE = ".czm-dsh-game-studio/sources.json";
var MAX_SOURCES = 20;
var MAX_GAMES_PER_SOURCE = 200;
var MAX_FEED_BYTES = 256 * 1024;
var FETCH_TIMEOUT_MS = 15e3;
var AUTO_REFRESH_INTERVAL_MS = 30 * 60 * 1e3;
var AUTO_REFRESH_COOLDOWN_MS = 2 * 60 * 1e3;
var COVER_EXT = /\.(jpe?g|png|webp|svg)$/iu;
var SHORTHAND_REPO = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u;
var FeedError = class extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.code = code;
  }
};
function defaultLabelFromBaseDir(baseDir) {
  const host = baseDir.hostname.toLowerCase();
  const parts = baseDir.pathname.split("/").filter(Boolean);
  if (host.endsWith(".github.io")) {
    const owner = host.slice(0, -".github.io".length);
    if (parts.length >= 1) return `${owner}/${parts[0]}`;
    return `${owner}/${host}`;
  }
  return `${baseDir.host}${baseDir.pathname.replace(/\/+$/u, "")}`;
}
function githubPagesBaseUrl(owner, repo) {
  const cleanOwner = owner.trim().toLowerCase();
  const cleanRepo = repo.trim().replace(/\.git$/iu, "");
  if (cleanRepo.toLowerCase() === `${cleanOwner}.github.io`) {
    return `https://${cleanOwner}.github.io/`;
  }
  return `https://${cleanOwner}.github.io/${encodeURIComponent(cleanRepo)}/`;
}
function resolveSourceCandidates(rawInput) {
  const input = String(rawInput ?? "").trim();
  if (!input) throw new FeedError("Enter a repository (e.g. finiking/dsh-games) or an https:// URL", "INVALID_SOURCE");
  if (!input.includes("://") && !input.startsWith("http:") && !input.startsWith("https:")) {
    const match = SHORTHAND_REPO.exec(input);
    if (!match) {
      throw new FeedError("Enter a repository as owner/repo or a full https:// URL", "INVALID_SOURCE");
    }
    const baseDir = githubPagesBaseUrl(match[1], match[2]);
    return [{
      baseDir,
      feedUrl: `${baseDir}games.json`,
      legacyUrl: `${baseDir}.czm-dsh-game-studio.json`,
      label: `${match[1]}/${match[2]}`
    }];
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new FeedError("Invalid URL", "INVALID_SOURCE");
  }
  if (parsed.protocol !== "https:") {
    throw new FeedError("Only https:// game sources are supported", "HTTPS_ONLY");
  }
  parsed.hash = "";
  parsed.search = "";
  const host = parsed.hostname.toLowerCase();
  if (host === "github.com" || host === "www.github.com") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      throw new FeedError("GitHub URL must include owner and repository (https://github.com/owner/repo)", "INVALID_SOURCE");
    }
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/iu, "");
    const baseDir = githubPagesBaseUrl(owner, repo);
    return [{
      baseDir,
      feedUrl: `${baseDir}games.json`,
      legacyUrl: `${baseDir}.czm-dsh-game-studio.json`,
      label: `${owner}/${repo}`
    }];
  }
  if (/\.json$/iu.test(parsed.pathname)) {
    const base = new URL("./", parsed);
    const isMarker = parsed.pathname.endsWith("/.czm-dsh-game-studio.json");
    return [{
      baseDir: base.href,
      feedUrl: isMarker ? `${base.href}games.json` : parsed.href,
      legacyUrl: `${base.href}.czm-dsh-game-studio.json`,
      label: defaultLabelFromBaseDir(base)
    }];
  }
  let dirUrl;
  if (/\.html?$/iu.test(parsed.pathname)) {
    dirUrl = new URL("./", parsed);
  } else if (parsed.pathname.endsWith("/")) {
    dirUrl = new URL(parsed.href);
  } else {
    dirUrl = new URL(`${parsed.href}/`);
  }
  const makeCandidate = (dir) => ({
    baseDir: dir.href,
    feedUrl: `${dir.href}games.json`,
    legacyUrl: `${dir.href}.czm-dsh-game-studio.json`,
    label: defaultLabelFromBaseDir(dir)
  });
  const parentDir = new URL("../", dirUrl);
  const hasDistinctParent = parentDir.origin === dirUrl.origin && parentDir.href !== dirUrl.href;
  if (/\/wall\/$/iu.test(dirUrl.pathname) && hasDistinctParent) {
    return [makeCandidate(parentDir), makeCandidate(dirUrl)];
  }
  const candidates = [makeCandidate(dirUrl)];
  if (hasDistinctParent) {
    candidates.push(makeCandidate(parentDir));
  }
  return candidates;
}
function resolveUnderFeedDir(relativeUrl, baseDir, kind) {
  if (typeof relativeUrl !== "string") return void 0;
  const trimmed = relativeUrl.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\u0000-\u001f\u007f]/u.test(trimmed)) return void 0;
  let resolved;
  try {
    resolved = new URL(trimmed, baseDir);
  } catch {
    return void 0;
  }
  if (resolved.protocol !== "https:") return void 0;
  if (resolved.origin !== baseDir.origin) return void 0;
  if (!resolved.pathname.startsWith(baseDir.pathname)) return void 0;
  if (kind === "cover") {
    if (!COVER_EXT.test(resolved.pathname)) return void 0;
    return resolved.href;
  }
  if (kind === "game") {
    const subPath = resolved.pathname.slice(baseDir.pathname.length).replace(/\/+$/u, "");
    if (!subPath || subPath === "index.html" || subPath === "wall" || subPath === "wall/index.html") {
      return void 0;
    }
  }
  return resolved.href;
}
function parseGamesFeed(raw, feedUrl, fallbackLabel) {
  let parsedFeedUrl;
  try {
    parsedFeedUrl = new URL(feedUrl);
  } catch {
    throw new FeedError("Invalid feed URL", "INVALID_SOURCE");
  }
  if (parsedFeedUrl.protocol !== "https:") {
    throw new FeedError("Only https:// game sources are supported", "HTTPS_ONLY");
  }
  const baseDir = new URL("./", parsedFeedUrl);
  const sourceId = baseDir.href;
  const sourceHost = baseDir.host;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FeedError("Feed is not a JSON object", "BAD_FEED");
  }
  const obj = raw;
  if (obj.format !== "dsh-games-feed" || !Array.isArray(obj.games)) {
    throw new FeedError("Not a dsh-games-feed document", "BAD_FEED");
  }
  if (obj.version !== void 0 && (typeof obj.version !== "number" || obj.version < 1)) {
    throw new FeedError("Unsupported feed version", "BAD_FEED");
  }
  const author = typeof obj.author === "string" && obj.author.trim() ? obj.author.trim().slice(0, 80) : void 0;
  const defaultName = fallbackLabel || defaultLabelFromBaseDir(baseDir);
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 120) : defaultName;
  const updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt : "";
  const wall = typeof obj.wall === "string" ? resolveUnderFeedDir(obj.wall, baseDir, "wall") ?? null : null;
  const games = [];
  let droppedCrossOrigin = 0;
  for (const entry of obj.games) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry;
    const slug = typeof item.slug === "string" && item.slug.trim() ? item.slug.trim().slice(0, 80) : "";
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 120) : slug;
    if (!slug || !title) continue;
    const resolvedUrl = resolveUnderFeedDir(item.url, baseDir, "game");
    if (!resolvedUrl) {
      droppedCrossOrigin += 1;
      continue;
    }
    let resolvedCover;
    if (item.cover !== void 0 && item.cover !== null && item.cover !== "") {
      resolvedCover = resolveUnderFeedDir(item.cover, baseDir, "cover");
      if (!resolvedCover) {
        droppedCrossOrigin += 1;
        continue;
      }
    }
    if (games.length >= MAX_GAMES_PER_SOURCE) continue;
    const dimension = item.dimension === "2d" || item.dimension === "3d" ? item.dimension : void 0;
    const orientation = item.orientation === "landscape" ? "landscape" : "portrait";
    const publishedAt = typeof item.publishedAt === "string" ? item.publishedAt : updatedAt;
    games.push({
      slug,
      title,
      url: resolvedUrl,
      ...resolvedCover ? { cover: resolvedCover } : {},
      ...dimension ? { dimension } : {},
      orientation,
      publishedAt,
      sourceId,
      sourceName: name,
      sourceHost
    });
  }
  return {
    sourceId,
    name,
    ...author ? { author } : {},
    updatedAt,
    wall,
    games,
    droppedCrossOrigin
  };
}
function parseLegacyManifest(raw, markerUrl, fallbackLabel) {
  let parsedUrl;
  try {
    parsedUrl = new URL(markerUrl);
  } catch {
    throw new FeedError("Invalid marker URL", "INVALID_SOURCE");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new FeedError("Only https:// game sources are supported", "HTTPS_ONLY");
  }
  const baseDir = new URL("./", parsedUrl);
  const sourceId = baseDir.href;
  const sourceHost = baseDir.host;
  if (!raw || typeof raw !== "object" || raw.tool !== "czm-dsh-game-studio") {
    throw new FeedError("Not a czm-dsh-game-studio repository", "BAD_FEED");
  }
  const obj = raw;
  const rawGames = obj.games && typeof obj.games === "object" && !Array.isArray(obj.games) ? obj.games : {};
  const entries = Object.entries(rawGames).sort((a, b) => {
    const ta = typeof a[1]?.publishedAt === "string" ? a[1].publishedAt : "";
    const tb = typeof b[1]?.publishedAt === "string" ? b[1].publishedAt : "";
    return tb.localeCompare(ta);
  });
  const name = fallbackLabel || defaultLabelFromBaseDir(baseDir);
  const games = [];
  let droppedCrossOrigin = 0;
  let newestAt = typeof obj.wall?.publishedAt === "string" ? obj.wall.publishedAt : "";
  for (const [slug, info] of entries) {
    if (!slug || !info || typeof info !== "object") continue;
    const resolvedUrl = resolveUnderFeedDir(`${encodeURIComponent(slug)}/`, baseDir, "game");
    if (!resolvedUrl) {
      droppedCrossOrigin += 1;
      continue;
    }
    let resolvedCover;
    if (info.cover !== void 0 && info.cover !== null && info.cover !== "") {
      resolvedCover = resolveUnderFeedDir(info.cover, baseDir, "cover");
      if (!resolvedCover) {
        droppedCrossOrigin += 1;
        continue;
      }
    }
    if (games.length >= MAX_GAMES_PER_SOURCE) continue;
    const title = typeof info.title === "string" && info.title.trim() ? info.title.trim().slice(0, 120) : slug;
    const publishedAt = typeof info.publishedAt === "string" ? info.publishedAt : "";
    if (publishedAt > newestAt) newestAt = publishedAt;
    const dimension = info.dimension === "2d" || info.dimension === "3d" ? info.dimension : void 0;
    const orientation = info.orientation === "landscape" ? "landscape" : "portrait";
    games.push({
      slug,
      title,
      url: resolvedUrl,
      ...resolvedCover ? { cover: resolvedCover } : {},
      ...dimension ? { dimension } : {},
      orientation,
      publishedAt,
      sourceId,
      sourceName: name,
      sourceHost
    });
  }
  return {
    sourceId,
    name,
    updatedAt: newestAt,
    wall: obj.wall ? `${baseDir.href}wall/` : null,
    games,
    droppedCrossOrigin
  };
}
async function fetchJsonWithLimit(url, options = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new FeedError("Only https:// game sources are supported", "HTTPS_ONLY");
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const maxBytes = options.maxBytes ?? MAX_FEED_BYTES;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let byteLimitExceeded = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => {
    controller.abort();
  };
  if (options.signal?.aborted) {
    clearTimeout(timer);
    throw new FeedError("Request was cancelled", "NETWORK");
  }
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  try {
    const response = await fetchFn(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal
    });
    if (response.status === 404) {
      return { status: 404 };
    }
    if (!response.ok) {
      throw new FeedError(`HTTP ${response.status}`, "NETWORK");
    }
    const contentLengthHeader = response.headers?.get?.("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        byteLimitExceeded = true;
        controller.abort();
        throw new FeedError(`Feed exceeds maximum size of ${Math.round(maxBytes / 1024)} KB`, "FEED_TOO_LARGE");
      }
    }
    let text;
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            byteLimitExceeded = true;
            await reader.cancel().catch(() => void 0);
            controller.abort();
            throw new FeedError(`Feed exceeds maximum size of ${Math.round(maxBytes / 1024)} KB`, "FEED_TOO_LARGE");
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      text = new TextDecoder().decode(merged);
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        throw new FeedError(`Feed exceeds maximum size of ${Math.round(maxBytes / 1024)} KB`, "FEED_TOO_LARGE");
      }
    }
    try {
      return { status: 200, data: JSON.parse(text) };
    } catch {
      throw new FeedError("Feed returned invalid JSON", "BAD_FEED");
    }
  } catch (error) {
    if (byteLimitExceeded) {
      throw new FeedError(`Feed exceeds maximum size of ${Math.round(maxBytes / 1024)} KB`, "FEED_TOO_LARGE");
    }
    if (error instanceof FeedError) throw error;
    if (timedOut) {
      throw new FeedError("Request timed out", "TIMEOUT");
    }
    throw new FeedError(error instanceof Error ? error.message : String(error), "NETWORK");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
async function discoverAndFetchSource(rawInput, options = {}) {
  const candidates = resolveSourceCandidates(rawInput);
  let lastError;
  for (const candidate of candidates) {
    try {
      const primary = await fetchJsonWithLimit(candidate.feedUrl, options);
      if (primary.status === 200) {
        const feed = parseGamesFeed(primary.data, candidate.feedUrl, candidate.label);
        const source = {
          id: candidate.baseDir,
          label: feed.name || candidate.label,
          ...candidate.feedUrl !== `${candidate.baseDir}games.json` ? { feedUrl: candidate.feedUrl } : {}
        };
        return { source, feed };
      }
    } catch (error) {
      if (error instanceof FeedError && (error.code === "FEED_TOO_LARGE" || error.code === "HTTPS_ONLY" || error.code === "TIMEOUT")) {
        throw error;
      }
      lastError = error instanceof FeedError ? error : new FeedError(String(error), "NETWORK");
    }
    if (candidate.legacyUrl) {
      try {
        const legacy = await fetchJsonWithLimit(candidate.legacyUrl, options);
        if (legacy.status === 200) {
          const feed = parseLegacyManifest(legacy.data, candidate.legacyUrl, candidate.label);
          const source = {
            id: candidate.baseDir,
            label: feed.name || candidate.label
          };
          return { source, feed };
        }
      } catch (error) {
        if (error instanceof FeedError && (error.code === "FEED_TOO_LARGE" || error.code === "HTTPS_ONLY" || error.code === "TIMEOUT")) {
          throw error;
        }
        lastError = error instanceof FeedError ? error : new FeedError(String(error), "NETWORK");
      }
    }
  }
  throw lastError ?? new FeedError("No games.json feed found at this address", "NOT_FOUND");
}
async function refreshSubscribedSource(source, previous, options = {}) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const feedUrl = source.feedUrl ?? `${source.id}games.json`;
  const legacyUrl = `${source.id}.czm-dsh-game-studio.json`;
  try {
    const primary = await fetchJsonWithLimit(feedUrl, options);
    if (primary.status === 200) {
      const parsed = parseGamesFeed(primary.data, feedUrl, source.label);
      return {
        sourceId: source.id,
        name: parsed.name || source.label,
        ...parsed.author ? { author: parsed.author } : {},
        updatedAt: parsed.updatedAt,
        fetchedAt: now,
        games: parsed.games,
        droppedCrossOrigin: parsed.droppedCrossOrigin,
        status: "ok"
      };
    }
    const legacy = await fetchJsonWithLimit(legacyUrl, options);
    if (legacy.status === 200) {
      const parsed = parseLegacyManifest(legacy.data, legacyUrl, source.label);
      return {
        sourceId: source.id,
        name: parsed.name || source.label,
        updatedAt: parsed.updatedAt,
        fetchedAt: now,
        games: parsed.games,
        droppedCrossOrigin: parsed.droppedCrossOrigin,
        status: "ok"
      };
    }
    throw new FeedError("games.json not found (404)", "NOT_FOUND");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      sourceId: source.id,
      name: previous?.name ?? source.label,
      ...previous?.author ? { author: previous.author } : {},
      updatedAt: previous?.updatedAt ?? "",
      fetchedAt: previous?.fetchedAt ?? "",
      games: previous?.games ?? [],
      droppedCrossOrigin: previous?.droppedCrossOrigin ?? 0,
      status: "error",
      error: message.slice(0, 200)
    };
  }
}
function onlineGameToShelfGame(game) {
  return {
    project: `online:${game.sourceId}:${game.slug}`,
    title: game.title,
    dimension: game.dimension,
    orientation: game.orientation,
    built: true,
    versions: 0,
    updatedAt: game.publishedAt,
    cover: game.cover,
    online: {
      url: game.url,
      sourceId: game.sourceId,
      sourceName: game.sourceName,
      sourceHost: game.sourceHost,
      slug: game.slug
    }
  };
}
function shouldAutoRefresh(lastRefreshAtMs, nowMs = Date.now(), cooldownMs = AUTO_REFRESH_COOLDOWN_MS) {
  if (lastRefreshAtMs === void 0 || !Number.isFinite(lastRefreshAtMs)) return true;
  return nowMs - lastRefreshAtMs >= cooldownMs;
}
function normalizeStoredSourceEntry(raw, fromWorkspace = false) {
  try {
    if (typeof raw === "string") {
      const [first2] = resolveSourceCandidates(raw);
      if (!first2) return void 0;
      return {
        id: first2.baseDir,
        label: first2.label,
        ...first2.feedUrl !== `${first2.baseDir}games.json` ? { feedUrl: first2.feedUrl } : {},
        ...fromWorkspace ? { fromWorkspace: true } : {}
      };
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
    const item = raw;
    const input = typeof item.id === "string" ? item.id : typeof item.url === "string" ? item.url : typeof item.source === "string" ? item.source : "";
    if (!input) return void 0;
    const [first] = resolveSourceCandidates(input);
    if (!first) return void 0;
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 120) : first.label;
    const feedUrl = typeof item.feedUrl === "string" && item.feedUrl.startsWith("https://") ? item.feedUrl : void 0;
    return {
      id: first.baseDir,
      label,
      ...feedUrl ? { feedUrl } : {},
      ...fromWorkspace ? { fromWorkspace: true } : {}
    };
  } catch {
    return void 0;
  }
}
function loadStoredSources(storage) {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!target) return [];
    const text = target.getItem(SOURCES_STORAGE_KEY);
    if (!text) return [];
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.sources) ? parsed.sources : [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const entry of list) {
      const normalized = normalizeStoredSourceEntry(entry, false);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      out.push(normalized);
      if (out.length >= MAX_SOURCES) break;
    }
    return out;
  } catch {
    return [];
  }
}
function saveStoredSources(sources, storage) {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!target) return;
    const clean = sources.filter((s2) => !s2.fromWorkspace).slice(0, MAX_SOURCES).map((s2) => ({ id: s2.id, label: s2.label, ...s2.feedUrl ? { feedUrl: s2.feedUrl } : {} }));
    target.setItem(SOURCES_STORAGE_KEY, JSON.stringify({ version: 1, sources: clean }));
  } catch {
  }
}
function parseWorkspaceSources(text) {
  try {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.sources) ? parsed.sources : [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const entry of list) {
      const normalized = normalizeStoredSourceEntry(entry, true);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      out.push(normalized);
      if (out.length >= MAX_SOURCES) break;
    }
    return out;
  } catch {
    return [];
  }
}
function mergeSources(localSources, workspaceSources) {
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of localSources) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= MAX_SOURCES) return merged;
  }
  for (const item of workspaceSources) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push({ ...item, fromWorkspace: true });
    if (merged.length >= MAX_SOURCES) return merged;
  }
  return merged;
}
function loadFeedCache(storage) {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!target) return {};
    const text = target.getItem(FEED_CACHE_STORAGE_KEY);
    if (!text) return {};
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const entries = parsed.feeds ?? parsed;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return {};
    const out = {};
    for (const [id, state] of Object.entries(entries)) {
      if (!state || typeof state !== "object" || Array.isArray(state)) continue;
      const st = state;
      if (typeof st.sourceId !== "string" || !Array.isArray(st.games)) continue;
      out[id] = {
        sourceId: st.sourceId,
        name: typeof st.name === "string" ? st.name : id,
        ...typeof st.author === "string" ? { author: st.author } : {},
        updatedAt: typeof st.updatedAt === "string" ? st.updatedAt : "",
        fetchedAt: typeof st.fetchedAt === "string" ? st.fetchedAt : "",
        games: st.games.slice(0, MAX_GAMES_PER_SOURCE),
        droppedCrossOrigin: typeof st.droppedCrossOrigin === "number" ? st.droppedCrossOrigin : 0,
        status: st.status === "error" ? "error" : "ok",
        ...typeof st.error === "string" ? { error: st.error } : {}
      };
    }
    return out;
  } catch {
    return {};
  }
}
function saveFeedCache(cache, storage) {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!target) return;
    const trimmed = {};
    for (const [id, state] of Object.entries(cache).slice(0, MAX_SOURCES)) {
      trimmed[id] = {
        sourceId: state.sourceId,
        name: state.name,
        ...state.author ? { author: state.author } : {},
        updatedAt: state.updatedAt,
        fetchedAt: state.fetchedAt,
        games: state.games.slice(0, MAX_GAMES_PER_SOURCE).map((g) => ({
          slug: g.slug,
          title: g.title,
          url: g.url,
          ...g.cover ? { cover: g.cover } : {},
          ...g.dimension ? { dimension: g.dimension } : {},
          orientation: g.orientation,
          publishedAt: g.publishedAt,
          sourceId: g.sourceId,
          sourceName: g.sourceName,
          sourceHost: g.sourceHost
        })),
        droppedCrossOrigin: state.droppedCrossOrigin,
        status: state.status,
        ...state.error ? { error: state.error } : {}
      };
    }
    target.setItem(FEED_CACHE_STORAGE_KEY, JSON.stringify({ version: 1, feeds: trimmed }));
  } catch {
  }
}

// src/client/locales.ts
var NS = "gameStudio";
var zh = {
  "tab.title": "\u6E38\u620F\u5DE5\u574A \xB7 {name}",
  "tab.loading": "\u6B63\u5728\u8F7D\u5165\u6E38\u620F\u2026",
  "tab.noBuild": "\u8FD8\u6CA1\u6709\u6784\u5EFA\uFF0C\u8BA9 agent \u8FD0\u884C game_studio_build\u3002",
  "tab.clickToPlay": "\u70B9\u4E00\u4E0B\u753B\u9762\u5F00\u59CB\u73A9\uFF0C\u952E\u76D8\u65B9\u5411\u952E / WASD \u79FB\u52A8",
  "tab.reload": "\u91CD\u65B0\u8F7D\u5165",
  "tab.rebuild": "\u91CD\u65B0\u6784\u5EFA",
  "tab.export": "\u5BFC\u51FA HTML",
  "tab.share": "\u624B\u673A\u626B\u7801",
  "tab.sharePublic": "\u516C\u7F51\u94FE\u63A5\uFF0830 \u5206\u949F\uFF09",
  "tab.shareOpening": "\u6B63\u5728\u5EFA\u7ACB\u2026",
  "tab.shareHint": "\u7528\u540C\u4E00 Wi-Fi \u4E0B\u7684\u624B\u673A\u626B\u7801\u5C31\u80FD\u73A9\uFF1B\u91CD\u65B0\u6784\u5EFA\u540E\u5728\u624B\u673A\u4E0A\u5237\u65B0\u5373\u53EF\u770B\u5230\u6700\u65B0\u7248\u3002",
  "tab.sharePublicHint": "\u4EFB\u4F55\u7F51\u7EDC\u90FD\u80FD\u6253\u5F00\uFF0C\u62FF\u5230\u94FE\u63A5\u7684\u4EBA\u90FD\u80FD\u73A9\u3002\u5230 {time} \u81EA\u52A8\u5173\u95ED\u3002",
  "tab.shareCopy": "\u590D\u5236\u94FE\u63A5",
  "tab.shareUntil": "{time} \u81EA\u52A8\u5173\u95ED",
  "tab.unshare": "\u505C\u6B62\u5206\u4EAB",
  "tab.noTunnelMac": "\u516C\u7F51\u94FE\u63A5\u9700\u8981\u5148\u5B89\u88C5 cloudflared\u3002macOS \u4E0A\u8FD0\u884C\uFF1A{install}",
  "tab.noTunnelWin": "\u516C\u7F51\u94FE\u63A5\u9700\u8981\u5148\u5B89\u88C5 cloudflared\u3002Windows \u4E0A\u8FD0\u884C\uFF1A{install}",
  "tab.noTunnelLinux": "\u516C\u7F51\u94FE\u63A5\u9700\u8981\u5148\u5B89\u88C5 cloudflared\u3002Linux \u8BF7\u4ECE\u5B98\u65B9\u9875\u9762\u4E0B\u8F7D\u5B89\u88C5\uFF1A{install}",
  "tab.publish": "\u53D1\u5E03\u5230 GitHub",
  "tab.publishUpdate": "\u66F4\u65B0\u53D1\u5E03",
  "tab.publishing": "\u6B63\u5728\u53D1\u5E03\u2026",
  "tab.publishConfirmHint": "\u5C06\u4E0A\u4F20\u5230\u4F60\u7684\u516C\u5F00\u4ED3\u5E93\uFF0C\u4EFB\u4F55\u4EBA\u90FD\u80FD\u770B\u5230",
  "tab.publishConfirmYes": "\u786E\u8BA4\u53D1\u5E03",
  "tab.publishCancel": "\u53D6\u6D88",
  "tab.publishedHint": "\u5DF2\u53D1\u5E03\u5230 GitHub Pages\uFF08{repo}\uFF09",
  "tab.publishDeploying": "GitHub \u6B63\u5728\u90E8\u7F72\uFF0C\u4E00\u4E24\u5206\u949F\u540E\u53EF\u4EE5\u6253\u5F00",
  "tab.publishOutdated": "\u6709\u65B0\u7684\u6784\u5EFA\u8FD8\u6CA1\u53D1\u5E03",
  "tab.unpublish": "\u4ECE GitHub \u5220\u9664",
  "tab.unpublishing": "\u6B63\u5728\u5220\u9664\u2026",
  "tab.unpublishConfirmHint": "\u5C06\u4ECE\u4F60\u7684\u516C\u5F00\u4ED3\u5E93\u5220\u9664\u8FD9\u4E2A\u6E38\u620F\uFF0C\u5DF2\u53D1\u5E03\u7684\u94FE\u63A5\u5C06\u5931\u6548",
  "tab.unpublishConfirmYes": "\u786E\u8BA4\u5220\u9664",
  "tab.noGhMac": "\u53D1\u5E03\u5230 GitHub \u9700\u8981\u5148\u5B89\u88C5 GitHub CLI\uFF08gh\uFF09\u3002macOS \u4E0A\u8FD0\u884C\uFF1A{install}\uFF0C\u7136\u540E\u8FD0\u884C gh auth login \u767B\u5F55\u3002",
  "tab.noGhWin": "\u53D1\u5E03\u5230 GitHub \u9700\u8981\u5148\u5B89\u88C5 GitHub CLI\uFF08gh\uFF09\u3002Windows \u4E0A\u8FD0\u884C\uFF1A{install}\uFF0C\u7136\u540E\u8FD0\u884C gh auth login \u767B\u5F55\u3002",
  "tab.noGhLinux": "\u53D1\u5E03\u5230 GitHub \u9700\u8981\u5148\u5B89\u88C5 GitHub CLI\uFF08gh\uFF09\u3002\u8BF7\u4ECE\u5B98\u65B9\u9875\u9762\u5B89\u88C5\uFF1A{install}\uFF0C\u7136\u540E\u8FD0\u884C gh auth login \u767B\u5F55\u3002",
  "tab.ghNotLoggedIn": "GitHub CLI \u8FD8\u6CA1\u6709\u767B\u5F55\u3002\u8BF7\u5728\u7EC8\u7AEF\u8FD0\u884C gh auth login \u767B\u5F55\u4F60\u7684 GitHub \u8D26\u53F7\u3002",
  "tab.ghFailed": "\u8FDE\u63A5 GitHub \u5931\u8D25\uFF0C\u68C0\u67E5\u7F51\u7EDC\u6216\u4EE3\u7406\u540E\u91CD\u8BD5",
  "tab.repoNotOurs": "\u4ED3\u5E93 {repo} \u5DF2\u5B58\u5728\u4E14\u4E0D\u662F\u672C\u63D2\u4EF6\u521B\u5EFA\u7684\uFF0C\u4E0D\u4F1A\u5F80\u91CC\u5199\u5165\u3002\u8BF7\u5728\u914D\u7F6E\u4E2D\u628A githubRepo \u6539\u6210\u522B\u7684\u4ED3\u5E93\u540D\u3002",
  "tab.versions": "\u7248\u672C",
  "tab.restore": "\u56DE\u5230\u8FD9\u7248",
  "tab.exported": "\u5DF2\u5BFC\u51FA\uFF1A{file}",
  "tab.build": "\u6784\u5EFA {id} \xB7 {size}",
  "tab.assets": "\u7D20\u6750",
  "tab.current": "\u5F53\u524D",
  "tab.currentRendered": "\u5F53\u524D \xB7 \u6E38\u620F\u5185",
  "tab.currentTemplate": "\u5F53\u524D \xB7 \u6A21\u677F\u56FE\u6807",
  "tab.sourceTemplate": "\u6A21\u677F\u7D20\u6750",
  "tab.sourceEdited": "\u9879\u76EE\u5185\u7ED8\u5236",
  "tab.spend": "\u672C\u9879\u76EE\u5DF2\u751F\u6210\uFF1A{parts}",
  "tab.spendOpenai": "OpenAI {count} \u5F20 \u2248 {usd}",
  "tab.spendCodex": "Codex {count} \u5F20\uFF08\u8BA2\u9605\u989D\u5EA6\uFF09",
  "tab.revert": "\u64A4\u56DE",
  "tab.apply": "\u7528\u8FD9\u5F20",
  "tab.failed": "\u672A\u901A\u8FC7\uFF1A{problems}",
  "tab.noCandidates": "\u8FD8\u6CA1\u6709\u5019\u9009\uFF0C\u8BA9 agent \u4E3A\u300C{slot}\u300D\u751F\u6210\u7D20\u6750",
  "tab.gameError": "\u6E38\u620F\u62A5\u9519\uFF1A{message}",
  "tab.phase": "\u72B6\u6001\uFF1A{phase} \xB7 \u5F97\u5206 {score}",
  "tab.busy": "\u5904\u7406\u4E2D\u2026",
  "tab.jobRunning": "{provider} \u6B63\u5728\u751F\u6210 \xB7 \u5DF2\u5B8C\u6210 {done}/{count} \xB7 \u5DF2\u7528 {elapsed}",
  "tab.jobFailed": "{provider} \u751F\u6210\u5931\u8D25\uFF1A{detail}",
  "tab.jobPartial": "{provider} \u6709 {failed} \u5F20\u6CA1\u751F\u6210\u51FA\u6765\uFF1A{detail}",
  "tab.jobInterrupted": "{provider} \u751F\u6210\u88AB\u4E2D\u65AD\uFF08DSH \u91CD\u542F\u8FC7\uFF09\uFF0C\u8BF7\u91CD\u65B0\u751F\u6210",
  "tab.jobRecovered": "{provider} \u751F\u6210\u65F6 DSH \u91CD\u542F\u8FC7\uFF0C\u5DF2\u753B\u597D\u7684 {done} \u5F20\u5DF2\u627E\u56DE",
  "tab.jobRecoveredPartial": "{provider} \u751F\u6210\u65F6 DSH \u91CD\u542F\u8FC7\uFF0C\u627E\u56DE {done}/{count} \u5F20\uFF0C\u5176\u4F59\u8BF7\u91CD\u65B0\u751F\u6210",
  "row.open": "\u6253\u5F00\u6E38\u620F\u5DE5\u574A",
  "row.running": "\u5904\u7406\u4E2D",
  "row.failed": "\u5931\u8D25",
  "row.create": "\u521B\u5EFA\u4E86\u6E38\u620F",
  "row.build": "\u6784\u5EFA\u5B8C\u6210",
  "row.candidates": "\u751F\u6210\u4E86 {count} \u4E2A\u5019\u9009",
  "row.background": "{provider} \u6B63\u5728\u540E\u53F0\u751F\u6210 {count} \u5F20\uFF0C\u597D\u4E86\u4F1A\u51FA\u73B0\u5728\u53F3\u680F",
  "row.apply": "\u5DF2\u6362\u4E0A\u65B0\u7D20\u6750",
  "row.revert": "\u5DF2\u64A4\u56DE\u7D20\u6750",
  "row.export": "\u5DF2\u5BFC\u51FA",
  "row.publish": "\u5DF2\u53D1\u5E03\u5230 GitHub Pages",
  "guide.title": "\u6E38\u620F\u5DE5\u574A \xB7 \u6E38\u620F\u5899",
  "guide.description": "\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u91CC\u505A\u8FC7\u7684\u6E38\u620F\uFF0C\u70B9\u5F00\u5C31\u80FD\u73A9",
  "shelf.title": "\u6E38\u620F\u5899",
  "shelf.count": "{count} \u6B3E",
  "shelf.refresh": "\u5237\u65B0",
  "shelf.scanning": "\u6B63\u5728\u627E\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u91CC\u7684\u6E38\u620F\u2026",
  "shelf.empty": "\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u91CC\u8FD8\u6CA1\u6709\u6E38\u620F\u3002\u5728\u5BF9\u8BDD\u91CC\u8BF4\u4E00\u53E5\uFF0C\u6BD4\u5982\u300C\u505A\u4E00\u4E2A\u5C0F\u6E38\u620F\uFF1A\u5C0F\u732B\u5728\u53A8\u623F\u5077\u9C7C\u5E72\uFF0C\u522B\u649E\u4E0A\u626B\u5730\u673A\u5668\u4EBA\u300D\u3002",
  "shelf.partial": "\u5DE5\u4F5C\u533A\u6BD4\u8F83\u5927\uFF0C\u53EA\u627E\u4E86\u524D\u9762\u4E00\u90E8\u5206\u6587\u4EF6\u5939\u3002",
  "shelf.noSession": "\u5148\u6253\u5F00\u4E00\u4E2A\u4F1A\u8BDD\uFF0C\u624D\u80FD\u770B\u5230\u5B83\u5DE5\u4F5C\u533A\u91CC\u7684\u6E38\u620F\u3002",
  "shelf.notBuilt": "\u8FD8\u6CA1\u6784\u5EFA",
  "shelf.versions": "{count} \u4E2A\u7248\u672C",
  "shelf.play": "\u6253\u5F00\u300A{title}\u300B",
  "shelf.all": "\u5168\u90E8",
  "shelf.online": "\u5728\u7EBF",
  "shelf.onlineBadge": "\u5728\u7EBF \xB7 {source}",
  "shelf.sources": "\u5728\u7EBF\u6E90",
  "shelf.sourcesCount": "\u5728\u7EBF\u6E90 ({count})",
  "shelf.sourcePlaceholder": "finiking/dsh-games \u6216 https://\u2026",
  "shelf.sourceAdd": "\u6DFB\u52A0",
  "shelf.sourceAdding": "\u6B63\u5728\u6DFB\u52A0\u2026",
  "shelf.sourceAdded": "\u5DF2\u8BA2\u9605 {name}\uFF08\u5171 {count} \u6B3E\uFF09",
  "shelf.sourceEmpty": "\u8FD8\u6CA1\u6709\u8BA2\u9605\u5728\u7EBF\u6E38\u620F\u6E90\u3002\u8F93\u5165\u4ED3\u5E93\uFF08\u5982 finiking/dsh-games\uFF09\u6216\u6E38\u620F\u94FE\u63A5\u5373\u53EF\u6DFB\u52A0\u3002",
  "shelf.sourceStatusOk": "\u6B63\u5E38",
  "shelf.sourceStatusLoading": "\u52A0\u8F7D\u4E2D\u2026",
  "shelf.sourceStatusError": "\u5931\u8D25\uFF1A{reason}",
  "shelf.sourceUpdated": "\u4E0A\u6B21\u66F4\u65B0 {time}",
  "shelf.sourceRemove": "\u79FB\u9664",
  "shelf.sourceFromWorkspace": "\u5DE5\u4F5C\u533A",
  "shelf.backToWall": "\u2190 \u8FD4\u56DE\u6E38\u620F\u5899",
  "shelf.onlineFrom": "\u6765\u81EA {host} \xB7 \u5185\u5BB9\u7531\u5BF9\u65B9\u63D0\u4F9B",
  "shelf.openExternal": "\u5728\u65B0\u7A97\u53E3\u6253\u5F00",
  "shelf.sortRecent": "\u6700\u8FD1\u4FEE\u6539",
  "shelf.sortVersions": "\u7248\u672C\u6700\u591A",
  "shelf.sortName": "\u540D\u79F0",
  "shelf.export": "\u5BFC\u51FA\u6E38\u620F\u5899",
  "shelf.exportHint": "\u628A\u5899\u4E0A\u73B0\u5728\u663E\u793A\u7684\u672C\u5730\u6E38\u620F\u6253\u5305\u6210\u4E00\u4E2A\u79BB\u7EBF\u7F51\u9875\uFF08\u4E0D\u542B\u5728\u7EBF\u6E38\u620F\uFF09\uFF0C\u70B9\u54EA\u4E2A\u73A9\u54EA\u4E2A\uFF0C\u53EF\u4EE5\u53D1\u7ED9\u670B\u53CB",
  "shelf.exporting": "\u6B63\u5728\u5BFC\u51FA\u2026",
  "shelf.exported": "\u5DF2\u5BFC\u51FA\uFF1A{file}\uFF08{count} \u6B3E \xB7 {size}\uFF09",
  "shelf.exportSkipped": "\u53E6\u6709 {count} \u6B3E\u8FD8\u6CA1\u6784\u5EFA\uFF0C\u6CA1\u653E\u8FDB\u53BB\u3002",
  "shelf.exportFailed": "\u5BFC\u51FA\u5931\u8D25\uFF1A{message}",
  "shelf.publish": "\u53D1\u5E03\u6E38\u620F\u5899",
  "shelf.publishHint": "\u628A\u5899\u4E0A\u5F53\u524D\u663E\u793A\u7684\u672C\u5730\u6E38\u620F\u53D1\u5E03\u5230\u4F60\u7684 GitHub Pages \u516C\u5F00\u4ED3\u5E93\uFF08\u4E0D\u542B\u5728\u7EBF\u6E38\u620F\uFF09",
  "shelf.publishing": "\u6B63\u5728\u53D1\u5E03\u2026",
  "shelf.published": "\u6E38\u620F\u5899\u5DF2\u53D1\u5E03\uFF1A{url}"
};
var en = {
  "tab.title": "Game Studio \xB7 {name}",
  "tab.loading": "Loading the game\u2026",
  "tab.noBuild": "Not built yet. Ask the agent to run game_studio_build.",
  "tab.clickToPlay": "Click the game to play; arrow keys / WASD to move",
  "tab.reload": "Reload",
  "tab.rebuild": "Rebuild",
  "tab.export": "Export HTML",
  "tab.share": "Play on phone",
  "tab.sharePublic": "Public link (30 min)",
  "tab.shareOpening": "Opening\u2026",
  "tab.shareHint": "Scan with a phone on the same Wi-Fi to play; after a rebuild, refresh on the phone.",
  "tab.sharePublicHint": "Anyone on any network with this link can play. Closes at {time}.",
  "tab.shareCopy": "Copy link",
  "tab.shareUntil": "Closes at {time}",
  "tab.unshare": "Stop sharing",
  "tab.noTunnelMac": "A public link requires cloudflared. On macOS, run: {install}",
  "tab.noTunnelWin": "A public link requires cloudflared. On Windows, run: {install}",
  "tab.noTunnelLinux": "A public link requires cloudflared. On Linux, install from: {install}",
  "tab.publish": "Publish to GitHub",
  "tab.publishUpdate": "Update published",
  "tab.publishing": "Publishing\u2026",
  "tab.publishConfirmHint": "Will upload to your public repository; anyone can view the files",
  "tab.publishConfirmYes": "Confirm publish",
  "tab.publishCancel": "Cancel",
  "tab.publishedHint": "Published on GitHub Pages ({repo})",
  "tab.publishDeploying": "GitHub is deploying; it should be ready in a minute or two",
  "tab.publishOutdated": "A newer build has not been published yet",
  "tab.unpublish": "Remove from GitHub",
  "tab.unpublishing": "Removing\u2026",
  "tab.unpublishConfirmHint": "Will remove this game from your public repository; its link will stop working",
  "tab.unpublishConfirmYes": "Confirm remove",
  "tab.noGhMac": "Publishing to GitHub requires GitHub CLI (gh). On macOS, run: {install}, then sign in with gh auth login.",
  "tab.noGhWin": "Publishing to GitHub requires GitHub CLI (gh). On Windows, run: {install}, then sign in with gh auth login.",
  "tab.noGhLinux": "Publishing to GitHub requires GitHub CLI (gh). Install from: {install}, then sign in with gh auth login.",
  "tab.ghNotLoggedIn": "GitHub CLI is not signed in. Run gh auth login in your terminal to sign in to your GitHub account.",
  "tab.ghFailed": "Could not connect to GitHub; check your network or proxy and try again",
  "tab.repoNotOurs": "Repository {repo} already exists and was not created by this plugin. Set githubRepo in config to a different repository name.",
  "tab.versions": "Versions",
  "tab.restore": "Go back",
  "tab.exported": "Exported: {file}",
  "tab.build": "Build {id} \xB7 {size}",
  "tab.assets": "Assets",
  "tab.current": "Current",
  "tab.currentRendered": "Current \xB7 in game",
  "tab.currentTemplate": "Current \xB7 template icon",
  "tab.sourceTemplate": "template art",
  "tab.sourceEdited": "drawn in project",
  "tab.spend": "Generated in this project: {parts}",
  "tab.spendOpenai": "OpenAI {count} \u2248 {usd}",
  "tab.spendCodex": "Codex {count} (plan usage)",
  "tab.revert": "Revert",
  "tab.apply": "Use this",
  "tab.failed": "Failed: {problems}",
  "tab.noCandidates": 'No candidates yet. Ask the agent to generate art for "{slot}".',
  "tab.gameError": "Game error: {message}",
  "tab.phase": "Phase: {phase} \xB7 score {score}",
  "tab.busy": "Working\u2026",
  "tab.jobRunning": "{provider} is drawing \xB7 {done}/{count} done \xB7 {elapsed}",
  "tab.jobFailed": "{provider} failed: {detail}",
  "tab.jobPartial": "{provider} missed {failed}: {detail}",
  "tab.jobInterrupted": "{provider} was interrupted (DSH restarted); generate again",
  "tab.jobRecovered": "{provider} was cut off by a DSH restart; the {done} finished image(s) were kept",
  "tab.jobRecoveredPartial": "{provider} was cut off by a DSH restart; kept {done} of {count}, generate the rest again",
  "row.open": "Open Game Studio",
  "row.running": "Working",
  "row.failed": "Failed",
  "row.create": "Game created",
  "row.build": "Built",
  "row.candidates": "{count} candidates generated",
  "row.background": "{provider} is drawing {count} in the background; they will appear in the sidebar",
  "row.apply": "New asset applied",
  "row.revert": "Asset reverted",
  "row.export": "Exported",
  "row.publish": "Published to GitHub Pages",
  "guide.title": "Game Studio \xB7 My games",
  "guide.description": "Games made in this workspace, ready to play",
  "shelf.title": "My games",
  "shelf.count": "{count} games",
  "shelf.refresh": "Refresh",
  "shelf.scanning": "Looking for games in this workspace\u2026",
  "shelf.empty": 'No games in this workspace yet. Ask in the chat, for example: "Make a small game: a kitten steals dried fish in a kitchen without bumping into the robot vacuum."',
  "shelf.partial": "This workspace is large; only the first folders were searched.",
  "shelf.noSession": "Open a session to see the games in its workspace.",
  "shelf.notBuilt": "Not built yet",
  "shelf.versions": "{count} versions",
  "shelf.play": 'Open "{title}"',
  "shelf.all": "All",
  "shelf.online": "Online",
  "shelf.onlineBadge": "Online \xB7 {source}",
  "shelf.sources": "Online sources",
  "shelf.sourcesCount": "Online sources ({count})",
  "shelf.sourcePlaceholder": "finiking/dsh-games or https://\u2026",
  "shelf.sourceAdd": "Add",
  "shelf.sourceAdding": "Adding\u2026",
  "shelf.sourceAdded": "Subscribed to {name} ({count} games)",
  "shelf.sourceEmpty": "No online game sources yet. Enter a repo (e.g. finiking/dsh-games) or game link to add one.",
  "shelf.sourceStatusOk": "OK",
  "shelf.sourceStatusLoading": "Loading\u2026",
  "shelf.sourceStatusError": "Failed: {reason}",
  "shelf.sourceUpdated": "Updated {time}",
  "shelf.sourceRemove": "Remove",
  "shelf.sourceFromWorkspace": "Workspace",
  "shelf.backToWall": "\u2190 Back to wall",
  "shelf.onlineFrom": "From {host} \xB7 provided by third party",
  "shelf.openExternal": "Open in new window",
  "shelf.sortRecent": "Recent",
  "shelf.sortVersions": "Most versions",
  "shelf.sortName": "Name",
  "shelf.export": "Export wall",
  "shelf.exportHint": "Pack the local games shown here into one offline web page (online games are not included); send it to friends",
  "shelf.exporting": "Exporting\u2026",
  "shelf.exported": "Exported: {file} ({count} games \xB7 {size})",
  "shelf.exportSkipped": "{count} more were never built and were left out.",
  "shelf.exportFailed": "Export failed: {message}",
  "shelf.publish": "Publish wall",
  "shelf.publishHint": "Publish the local games shown here to your public GitHub Pages repository (online games are not included)",
  "shelf.publishing": "Publishing\u2026",
  "shelf.published": "Game wall published: {url}"
};
function publishState(published, currentBuildId, t) {
  if (!published || typeof published.url !== "string" || !published.url) {
    return {
      status: "unpublished",
      hasUpdate: false,
      deploying: false,
      buttonLabel: t("tab.publish"),
      hint: null,
      outdatedHint: null
    };
  }
  const hasUpdate = Boolean(currentBuildId && published.buildId && published.buildId !== currentBuildId);
  const deploying = published.status === "building";
  return {
    status: hasUpdate ? "outdated" : "published",
    hasUpdate,
    deploying,
    buttonLabel: hasUpdate ? t("tab.publishUpdate") : t("tab.publish"),
    hint: deploying ? t("tab.publishDeploying") : t("tab.publishedHint", { repo: published.repo }),
    outdatedHint: hasUpdate ? t("tab.publishOutdated") : null
  };
}
function shareCopy(share, t, time) {
  if (share.scope === "public") {
    return { hint: t("tab.sharePublicHint", { time }), until: null, isPublic: true };
  }
  return { hint: t("tab.shareHint"), until: t("tab.shareUntil", { time }), isPublic: false };
}
function commandErrorCopy(text, t) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      if (parsed.code === "NO_TUNNEL") {
        const platform = parsed.platform === "win32" || parsed.platform === "linux" ? parsed.platform : "darwin";
        const defaultInstall = platform === "win32" ? "winget install --id Cloudflare.cloudflared" : platform === "linux" ? "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/" : "brew install cloudflared";
        const install = typeof parsed.install === "string" && parsed.install ? parsed.install : defaultInstall;
        const key = platform === "win32" ? "tab.noTunnelWin" : platform === "linux" ? "tab.noTunnelLinux" : "tab.noTunnelMac";
        return t(key, { install });
      }
      if (parsed.code === "NO_GH") {
        const platform = parsed.platform === "win32" || parsed.platform === "linux" ? parsed.platform : "darwin";
        const defaultInstall = platform === "win32" ? "winget install --id GitHub.cli" : platform === "linux" ? "https://cli.github.com" : "brew install gh";
        const install = typeof parsed.install === "string" && parsed.install ? parsed.install : defaultInstall;
        const key = platform === "win32" ? "tab.noGhWin" : platform === "linux" ? "tab.noGhLinux" : "tab.noGhMac";
        return t(key, { install });
      }
      if (parsed.code === "GH_NOT_LOGGED_IN") {
        return t("tab.ghNotLoggedIn");
      }
      if (parsed.code === "GH_FAILED") {
        return t("tab.ghFailed");
      }
      if (parsed.code === "REPO_NOT_OURS") {
        const repo = typeof parsed.repo === "string" && parsed.repo ? parsed.repo : "dsh-games";
        return t("tab.repoNotOurs", { repo });
      }
    }
  } catch {
  }
  return text;
}
var SHARE_HEARTBEAT_MAX_AGE_MS = 6e4;
function liveShare(share, heartbeat, now = Date.now()) {
  if (!share || !heartbeat) return void 0;
  if (typeof share.url !== "string" || !share.url || heartbeat.url !== share.url) return void 0;
  const expiresAt = Date.parse(share.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return void 0;
  const beatAt = Date.parse(heartbeat.at);
  if (!Number.isFinite(beatAt) || now - beatAt > SHARE_HEARTBEAT_MAX_AGE_MS) return void 0;
  return share;
}

// src/client/shelf.ts
var SKIP = /* @__PURE__ */ new Set(["node_modules", "dist", "assets", "build", "out", "vendor", "target"]);
var IMAGE = /\.(png|jpe?g|webp|svg)$/iu;
var DEFAULTS = { maxDepth: 2, maxLists: 80, concurrency: 4 };
function joinPath(dir, name) {
  return `${dir.replace(/[\\/]+$/u, "")}/${name}`;
}
function isDir(entry) {
  return entry.type === "directory";
}
async function findGameDirs(list, root, signal, options = {}) {
  const { maxDepth, maxLists } = { ...DEFAULTS, ...options };
  const dirs = [];
  let partial = false;
  let lists = 0;
  let level = [root];
  for (let depth = 0; depth <= maxDepth && level.length > 0; depth++) {
    const next = [];
    for (const dir of level) {
      if (signal.aborted) return { dirs, partial: true };
      if (lists >= maxLists) {
        partial = true;
        break;
      }
      lists += 1;
      let listing;
      try {
        listing = await list(dir, signal);
      } catch {
        continue;
      }
      if (listing.truncated) partial = true;
      const names = new Map(listing.entries.map((entry) => [entry.name, entry]));
      const manifest = names.get("game.json");
      const studio = names.get(".studio");
      if (manifest && !isDir(manifest) && studio && isDir(studio)) {
        dirs.push(dir);
        continue;
      }
      if (depth === maxDepth) continue;
      for (const entry of listing.entries) {
        if (isDir(entry) && !entry.name.startsWith(".") && !SKIP.has(entry.name)) next.push(joinPath(dir, entry.name));
      }
    }
    if (lists >= maxLists && next.length > 0) partial = true;
    level = next.sort();
  }
  return { dirs, partial };
}
async function readJson(read, path, signal) {
  try {
    return JSON.parse(await read(path, signal));
  } catch {
    return void 0;
  }
}
async function listNames(list, path, signal) {
  try {
    return (await list(path, signal)).entries;
  } catch {
    return [];
  }
}
async function pickCover(list, project, manifest, signal) {
  const studio = joinPath(project, ".studio");
  const studioEntries = await listNames(list, studio, signal);
  if (studioEntries.some((entry) => entry.name === "cover.jpg" && !isDir(entry))) return joinPath(studio, "cover.jpg");
  if (studioEntries.some((entry) => entry.name === "playtest" && isDir(entry))) {
    const playtests = joinPath(studio, "playtest");
    const runs = (await listNames(list, playtests, signal)).filter((entry) => isDir(entry) && entry.name.startsWith("run-")).map((entry) => entry.name).sort().reverse();
    for (const run of runs.slice(0, 3)) {
      const shots = new Set((await listNames(list, joinPath(playtests, run), signal)).map((entry) => entry.name));
      for (const shot of ["mid.jpg", "title.jpg", "end.jpg"]) if (shots.has(shot)) return joinPath(joinPath(playtests, run), shot);
    }
  }
  const slots = manifest?.slots ?? {};
  const hero = slots.hero ?? Object.values(slots)[0];
  const file = typeof hero?.file === "string" ? hero.file : void 0;
  return file && IMAGE.test(file) && !file.startsWith("/") && !file.includes("..") ? joinPath(project, file) : void 0;
}
async function describeGame(list, read, project, signal) {
  const [manifest, state] = await Promise.all([
    readJson(read, joinPath(project, "game.json"), signal),
    readJson(read, joinPath(project, ".studio/state.json"), signal)
  ]);
  const title = [state?.title, manifest?.title].find((value) => typeof value === "string" && value.trim() !== "");
  const template = manifest?.template;
  const orientation = (state?.orientation ?? manifest?.orientation) === "landscape" ? "landscape" : "portrait";
  const versions = Array.isArray(state?.versions) ? state.versions : [];
  const newest = versions[0];
  const updatedAt = typeof state?.updatedAt === "string" ? state.updatedAt : typeof newest?.createdAt === "string" ? newest.createdAt : "";
  return {
    project,
    title: title ?? project.split(/[\\/]/u).filter(Boolean).at(-1) ?? project,
    dimension: template === "voxel" ? "3d" : template === "collector" ? "2d" : void 0,
    orientation,
    built: state?.build !== null && state?.build !== void 0,
    versions: versions.length,
    updatedAt,
    cover: await pickCover(list, project, manifest, signal)
  };
}
async function scanShelf(list, read, root, signal, options = {}) {
  const { concurrency } = { ...DEFAULTS, ...options };
  const found = await findGameDirs(list, root, signal, options);
  const games = [];
  for (let i = 0; i < found.dirs.length; i += concurrency) {
    if (signal.aborted) break;
    games.push(...await Promise.all(found.dirs.slice(i, i + concurrency).map((dir) => describeGame(list, read, dir, signal))));
  }
  games.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
  return { games, partial: found.partial };
}
var collator = new Intl.Collator(["zh-Hans-CN", "en"], { numeric: true, sensitivity: "base" });
function mergeShelfGames(localGames, onlineGames) {
  if (onlineGames.length === 0) return localGames;
  return [...localGames, ...onlineGames].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || collator.compare(a.title, b.title));
}
function viewGames(games, filter, sort, onlineOnly = false) {
  const shown = games.filter((game) => (!onlineOnly || Boolean(game.online)) && (filter === "all" || game.dimension === filter));
  if (sort === "versions") return [...shown].sort((a, b) => b.versions - a.versions || b.updatedAt.localeCompare(a.updatedAt));
  if (sort === "name") return [...shown].sort((a, b) => collator.compare(a.title, b.title));
  return shown;
}
function dimensionCounts(games, onlineOnly = false) {
  const pool = onlineOnly ? games.filter((game) => Boolean(game.online)) : games;
  return {
    all: pool.length,
    "2d": pool.filter((game) => game.dimension === "2d").length,
    "3d": pool.filter((game) => game.dimension === "3d").length
  };
}
function localWallProjects(games) {
  return games.filter((game) => !game.online).map((game) => game.project);
}
function builtLocalGamesCount(games) {
  return games.filter((game) => !game.online && game.built).length;
}

// src/client/index.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var ID = "@local/czm-dsh-game-studio";
var KIND = "game-studio";
var SHELF_ID = "@local/czm-dsh-game-studio/shelf";
var SHELF_KIND = "game-studio-shelf";
var ADDRESS_PREFIX = "dsh-resource://game-studio/session/";
var TOOLS = ["game_studio_create", "game_studio_build", "game_studio_generate_asset", "game_studio_apply_asset", "game_studio_revert_asset", "game_studio_export", "game_studio_publish"];
function studioAddress(sessionId, project) {
  return `${ADDRESS_PREFIX}${encodeURIComponent(sessionId)}/${encodeURIComponent(project)}`;
}
function parseStudioAddress(address) {
  if (!address.startsWith(ADDRESS_PREFIX)) return void 0;
  const [session, project, extra] = address.slice(ADDRESS_PREFIX.length).split("/");
  if (!session || !project || extra !== void 0) return void 0;
  try {
    return { sessionId: decodeURIComponent(session), project: decodeURIComponent(project) };
  } catch {
    return void 0;
  }
}
function baseName(path) {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path;
}
function join(dir, file) {
  return `${dir.replace(/[\\/]+$/u, "")}/${file}`;
}
var refreshBus = new EventTarget();
function announceRefresh(project) {
  refreshBus.dispatchEvent(new CustomEvent("refresh", { detail: project }));
}
var tok = {
  text: "var(--dsw-alias-label-primary, inherit)",
  muted: "var(--dsw-alias-label-secondary, #888)",
  border: "var(--dsw-alias-border-l2, rgba(128,128,128,.3))",
  layer: "var(--dsw-alias-bg-layer-1, rgba(128,128,128,.08))",
  active: "var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.18))",
  danger: "var(--dsw-alias-label-danger, #d33)"
};
var s = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, color: tok.text, fontSize: 13 },
  bar: { display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderBottom: `1px solid ${tok.border}`, flexWrap: "wrap" },
  title: { fontWeight: 600, marginRight: "auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  button: { font: "inherit", fontSize: 12, padding: "3px 9px", borderRadius: 6, border: `1px solid ${tok.border}`, background: "transparent", color: "inherit", cursor: "pointer" },
  stage: { position: "relative", flex: "1 1 55%", minHeight: 200, background: "#000" },
  frame: { position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, display: "block" },
  hint: { padding: "6px 10px", color: tok.muted, fontSize: 12, borderBottom: `1px solid ${tok.border}` },
  error: { padding: "6px 10px", color: tok.danger, fontSize: 12, borderBottom: `1px solid ${tok.border}` },
  panel: { flex: "1 1 45%", overflow: "auto", padding: "8px 10px", minHeight: 0 },
  slot: { borderTop: `1px solid ${tok.border}`, padding: "8px 0" },
  slotHead: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 },
  thumbs: { display: "flex", gap: 8, flexWrap: "wrap" },
  thumb: { width: 76, display: "flex", flexDirection: "column", gap: 4, alignItems: "stretch" },
  img: { width: 76, height: 76, objectFit: "contain", borderRadius: 8, border: `1px solid ${tok.border}`, background: `repeating-conic-gradient(${tok.layer} 0% 25%, transparent 0% 50%) 50% / 12px 12px` },
  small: { fontSize: 11, color: tok.muted },
  row: { display: "flex", alignItems: "center", gap: 8, padding: "4px 0", fontSize: 13 }
};
function clock(iso) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
var POLL_MS = 3e3;
var SHARE_POLL_MS = 25e3;
function elapsed(since) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1e3));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function providerName(provider) {
  return provider === "codex" ? "Codex" : provider === "openai" ? "OpenAI" : provider;
}
function sourceLabel(record, t) {
  if (record === null) return "";
  if (record.source === "generated") return `${providerName(record.provider ?? "")} \xB7 ${record.model ?? ""}`;
  if (record.source === "template") return t("tab.sourceTemplate");
  if (record.source === "edited") return t("tab.sourceEdited");
  return record.source;
}
function spendLine(spend, t) {
  if (spend === void 0 || spend.openaiImages + spend.codexImages === 0) return "";
  const parts = [];
  if (spend.openaiImages > 0) {
    parts.push(t("tab.spendOpenai", { count: String(spend.openaiImages), usd: spend.openaiUsd < 0.01 ? "<$0.01" : `$${spend.openaiUsd.toFixed(2)}` }));
  }
  if (spend.codexImages > 0) parts.push(t("tab.spendCodex", { count: String(spend.codexImages) }));
  return t("tab.spend", { parts: parts.join(" \xB7 ") });
}
function mimeOf(path) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}
function useFileUrl(readBytes, sessionId, path, version, type) {
  const [url, setUrl] = (0, import_react.useState)();
  (0, import_react.useEffect)(() => {
    if (path === void 0) {
      setUrl(void 0);
      return;
    }
    const controller = new AbortController();
    let created;
    readBytes(sessionId, path, controller.signal).then((file) => {
      if (controller.signal.aborted) return;
      created = URL.createObjectURL(new Blob([file.data], { type: type ?? mimeOf(path) }));
      setUrl(created);
    }).catch(() => {
      if (!controller.signal.aborted) setUrl(void 0);
    });
    return () => {
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [readBytes, sessionId, path, version, type]);
  return url;
}
function Thumb({ readBytes, sessionId, path, version, children, title, src }) {
  const fileUrl = useFileUrl(readBytes, sessionId, src === void 0 ? path : void 0, version);
  const url = src ?? fileUrl;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.thumb, title, children: [
    url ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("img", { src: url, alt: "", style: s.img }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.img }),
    children
  ] });
}
function StudioTab(props) {
  const { useTabInfo, t, readBytes, runCommand } = props;
  const { tab } = useTabInfo();
  const target = (0, import_react.useMemo)(() => parseStudioAddress(tab.contentId), [tab.contentId]);
  if (target === void 0) throw new Error(`czm-dsh-game-studio: not a studio address "${tab.contentId}"`);
  const { sessionId, project } = target;
  const [version, setVersion] = (0, import_react.useState)(0);
  const [tick, setTick] = (0, import_react.useState)(0);
  const [state, setState] = (0, import_react.useState)();
  const [heartbeat, setHeartbeat] = (0, import_react.useState)(null);
  const [published, setPublished] = (0, import_react.useState)(null);
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [openingPublic, setOpeningPublic] = (0, import_react.useState)(false);
  const [publishing, setPublishing] = (0, import_react.useState)(false);
  const [confirmAction, setConfirmAction] = (0, import_react.useState)(null);
  const [notice, setNotice] = (0, import_react.useState)();
  const [game, setGame] = (0, import_react.useState)();
  const [renders, setRenders] = (0, import_react.useState)({});
  const frame = (0, import_react.useRef)(null);
  const reload = (0, import_react.useCallback)(() => {
    setVersion((value) => value + 1);
  }, []);
  (0, import_react.useEffect)(() => {
    const listener = (event) => {
      if (event.detail === project) reload();
    };
    refreshBus.addEventListener("refresh", listener);
    return () => {
      refreshBus.removeEventListener("refresh", listener);
    };
  }, [project, reload]);
  (0, import_react.useEffect)(() => {
    const controller = new AbortController();
    const decode = (res) => {
      if (res.status !== "fulfilled") return null;
      try {
        return JSON.parse(new TextDecoder().decode(res.value.data));
      } catch {
        return null;
      }
    };
    void Promise.allSettled([
      readBytes(sessionId, join(project, ".studio/state.json"), controller.signal),
      readBytes(sessionId, join(project, ".studio/share-alive.json"), controller.signal),
      readBytes(sessionId, join(project, ".studio/published.json"), controller.signal)
    ]).then(([stateRes, beatRes, pubRes]) => {
      if (controller.signal.aborted) return;
      setState(decode(stateRes));
      setHeartbeat(decode(beatRes));
      setPublished(decode(pubRes));
    });
    return () => {
      controller.abort();
    };
  }, [readBytes, sessionId, project, version, tick]);
  const running = state?.jobs?.some((job) => job.status === "running") ?? false;
  (0, import_react.useEffect)(() => {
    const timer = setInterval(() => {
      setTick((value) => value + 1);
    }, running ? POLL_MS : SHARE_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running]);
  const gameUrl = useFileUrl(
    readBytes,
    sessionId,
    state?.build ? join(project, "dist/index.html") : void 0,
    `${version}:${state?.build?.buildId ?? ""}`,
    "text/html"
  );
  (0, import_react.useEffect)(() => {
    setGame(void 0);
    setRenders({});
  }, [gameUrl]);
  (0, import_react.useEffect)(() => {
    const onMessage = (event) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.source !== "czm-dsh-game-studio") return;
      if (data.type === "state" && typeof data.phase === "string") setGame({ phase: data.phase, score: Number(data.score) || 0 });
      if (data.type === "error" && typeof data.message === "string") setNotice({ kind: "error", text: t("tab.gameError", { message: data.message.slice(0, 300) }) });
      if (data.type === "renders" && data.renders && typeof data.renders === "object") {
        const accepted = {};
        for (const [slot, value] of Object.entries(data.renders)) {
          if (typeof value === "string" && value.startsWith("data:image/png;base64,") && value.length < 2e6) accepted[slot] = value;
        }
        setRenders(accepted);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [t]);
  const run = (0, import_react.useCallback)(async (action, payload) => {
    setBusy(true);
    if (action === "share" && payload.scope === "public") setOpeningPublic(true);
    if (action === "publish" || action === "unpublish") setPublishing(true);
    setNotice(void 0);
    try {
      const result = await runCommand(sessionId, `${action} ${JSON.stringify({ project, ...payload })}`);
      if (!result.ok) {
        setNotice({ kind: "error", text: commandErrorCopy(result.text, t) });
        return;
      }
      if (action === "export") {
        const file = JSON.parse(result.text).file ?? "";
        setNotice({ kind: "info", text: t("tab.exported", { file }) });
      }
      reload();
    } finally {
      setOpeningPublic(false);
      setPublishing(false);
      setBusy(false);
    }
  }, [runCommand, sessionId, project, reload, t]);
  const title = state?.title ?? baseName(project);
  const activeShare = liveShare(state?.share, heartbeat);
  const activeShareCopy = activeShare ? shareCopy(activeShare, t, clock(activeShare.expiresAt)) : void 0;
  const pubInfo = publishState(published, state?.build?.buildId, t);
  const lang = t("tab.reload") === "\u91CD\u65B0\u8F7D\u5165" ? "zh" : "en";
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.root, "data-plugin": "czm-dsh-game-studio", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.bar, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.title, title: project, children: title }),
      state?.build && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("tab.build", { id: state.build.buildId, size: `${Math.round(state.build.bytes / 1024)} KB` }) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: reload, disabled: busy, children: t("tab.reload") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        void run("build", {});
      }, disabled: busy, children: t("tab.rebuild") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        void run("export", {});
      }, disabled: busy, children: t("tab.export") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        void run("share", { minutes: "30" });
      }, disabled: busy, children: t("tab.share") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        void run("share", { minutes: "30", scope: "public" });
      }, disabled: busy, children: openingPublic ? t("tab.shareOpening") : t("tab.sharePublic") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        setConfirmAction((v) => v === "publish" ? null : "publish");
      }, disabled: busy, children: publishing ? t("tab.publishing") : pubInfo.buttonLabel })
    ] }),
    confirmAction === "publish" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.hint, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: t("tab.publishConfirmHint") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, disabled: busy, onClick: () => {
        setConfirmAction(null);
        void run("publish", { lang });
      }, children: t("tab.publishConfirmYes") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, disabled: busy, onClick: () => {
        setConfirmAction(null);
      }, children: t("tab.publishCancel") })
    ] }),
    published && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.hint, display: "flex", flexDirection: "column", gap: 4 }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: pubInfo.hint }),
        pubInfo.outdatedHint && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: { color: tok.muted }, children: [
          "\xB7 ",
          pubInfo.outdatedHint
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { style: { fontSize: 11, wordBreak: "break-all", userSelect: "text" }, children: published.url }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: s.button,
            onClick: () => {
              void navigator.clipboard?.writeText(published.url).catch(() => void 0);
            },
            children: t("tab.shareCopy")
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: s.button,
            disabled: busy,
            onClick: () => {
              setConfirmAction((v) => v === "unpublish" ? null : "unpublish");
            },
            children: t("tab.unpublish")
          }
        )
      ] }),
      confirmAction === "unpublish" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 2 }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: t("tab.unpublishConfirmHint") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: s.button,
            disabled: busy,
            onClick: () => {
              setConfirmAction(null);
              void run("publish", { remove: true, lang });
            },
            children: t("tab.unpublishConfirmYes")
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, disabled: busy, onClick: () => {
          setConfirmAction(null);
        }, children: t("tab.publishCancel") })
      ] })
    ] }),
    activeShare && activeShareCopy && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.hint, display: "flex", gap: 10, alignItems: "center" }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "img",
        {
          alt: "",
          style: { width: 112, height: 112, background: "#fff", borderRadius: 6, padding: 4, flex: "none" },
          src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(activeShare.qrSvg)}`
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: activeShareCopy.hint }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { style: { fontSize: 11, wordBreak: "break-all", userSelect: "text" }, children: activeShare.url }),
        activeShareCopy.until && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: activeShareCopy.until }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" }, children: [
          activeShareCopy.isPublic && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              style: s.button,
              onClick: () => {
                void navigator.clipboard?.writeText(activeShare.url).catch(() => void 0);
              },
              children: t("tab.shareCopy")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, disabled: busy, onClick: () => {
            void run("unshare", {});
          }, children: t("tab.unshare") })
        ] })
      ] })
    ] }),
    notice && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: notice.kind === "error" ? s.error : s.hint, children: notice.text }),
    state === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: t("tab.loading") }) : state === null || state.build === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: t("tab.noBuild") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: game ? t("tab.phase", { phase: game.phase, score: String(game.score) }) : t("tab.clickToPlay") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: state.orientation === "landscape" ? { ...s.stage, flex: "none", aspectRatio: "16 / 9", minHeight: 0 } : s.stage, children: gameUrl && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "iframe",
        {
          ref: frame,
          src: gameUrl,
          title,
          style: s.frame,
          sandbox: "allow-scripts",
          allow: "fullscreen",
          referrerPolicy: "no-referrer"
        },
        gameUrl
      ) })
    ] }),
    state && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.panel, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { fontWeight: 600, marginBottom: 4 }, children: [
        t("tab.assets"),
        busy ? ` \xB7 ${t("tab.busy")}` : ""
      ] }),
      spendLine(state.spend, t) && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.small, marginBottom: 4 }, children: spendLine(state.spend, t) }),
      Object.entries(state.slots).map(([slot, info]) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.slot, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.slotHead, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: info.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: sourceLabel(info.record, t) }),
          info.history > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              style: { ...s.button, marginLeft: "auto" },
              disabled: busy,
              onClick: () => {
                void run("revert", { slot });
              },
              children: t("tab.revert")
            }
          )
        ] }),
        (state.jobs ?? []).filter((job) => job.slot === slot).slice(0, 1).map((job) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(JobLine, { job, t }, job.id)),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.thumbs, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            Thumb,
            {
              readBytes,
              sessionId,
              path: join(project, info.file),
              version,
              title: info.record?.prompt,
              ...info.record?.source === "template" && renders[slot] ? { src: renders[slot] } : {},
              children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: info.record?.source === "template" ? renders[slot] ? t("tab.currentRendered") : t("tab.currentTemplate") : t("tab.current") })
            }
          ),
          info.candidates.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { ...s.small, alignSelf: "center" }, children: t("tab.noCandidates", { slot: info.label }) }),
          info.candidates.map((candidate) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            Thumb,
            {
              readBytes,
              sessionId,
              path: candidate.file,
              version: 0,
              title: candidate.pass ? candidate.prompt : t("tab.failed", { problems: candidate.problems.join("; ") }),
              children: [
                candidate.number !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: { ...s.small, textAlign: "center" }, children: [
                  "#",
                  candidate.number
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "button",
                  {
                    type: "button",
                    style: s.button,
                    disabled: busy || !candidate.pass,
                    onClick: () => {
                      void run("apply", { slot, candidate: candidate.id });
                    },
                    children: t("tab.apply")
                  }
                )
              ]
            },
            candidate.id
          ))
        ] })
      ] }, slot)),
      (state.versions ?? []).length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.slot, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { fontWeight: 600, marginBottom: 4 }, children: t("tab.versions") }),
        (state.versions ?? []).map((version2, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.row, padding: "2px 0" }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: { ...s.small, minWidth: 34 }, children: [
            "v",
            version2.number
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: version2.note, children: version2.note }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: clock(version2.createdAt) }),
          index === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { ...s.small, minWidth: 64, textAlign: "center" }, children: t("tab.current") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              style: { ...s.button, minWidth: 64 },
              disabled: busy,
              onClick: () => {
                void run("restore", { version: String(version2.number) });
              },
              children: t("tab.restore")
            }
          )
        ] }, version2.number))
      ] })
    ] })
  ] });
}
function JobLine({ job, t }) {
  const provider = providerName(job.provider);
  const detail = (job.detail ?? "").slice(0, 200);
  if (job.status === "running") {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.small, marginBottom: 6 }, children: t("tab.jobRunning", { provider, done: String(job.done), count: String(job.count), elapsed: elapsed(job.startedAt) }) });
  }
  if (job.status === "interrupted" && (job.recovered ?? 0) > 0) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.small, marginBottom: 6 }, children: t(job.done < job.count ? "tab.jobRecoveredPartial" : "tab.jobRecovered", { provider, done: String(job.done), count: String(job.count) }) });
  }
  if (job.status === "interrupted") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.small, marginBottom: 6 }, children: t("tab.jobInterrupted", { provider }) });
  if (job.failed === 0) return null;
  const key = job.done > 0 ? "tab.jobPartial" : "tab.jobFailed";
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.small, color: tok.danger, marginBottom: 6 }, children: t(key, { provider, failed: String(job.failed), detail }) });
}
var shelfStyle = {
  // Scrolling lives on this wrapper: a height-capped grid would squeeze its rows below the tiles' aspect-ratio height.
  scroll: { flex: "1 1 auto", minHeight: 0, overflow: "auto" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(168px, 1fr))", gridAutoRows: "max-content", gap: 8, padding: 10 },
  tile: { position: "relative", display: "block", width: "100%", aspectRatio: "4 / 3", padding: 0, border: 0, borderRadius: 10, overflow: "hidden", cursor: "pointer", font: "inherit", textAlign: "left", color: "#fff", background: "#1d1f24" },
  // Character art (no playtest yet) sits whole on a soft backdrop above the caption.
  art: { position: "absolute", inset: "8% 12% 30%", width: "76%", height: "62%", objectFit: "contain" },
  artBackdrop: { position: "absolute", inset: 0, background: "radial-gradient(circle at 50% 40%, #3a3f4b 0%, #1d1f24 75%)" },
  shot: { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" },
  caption: { position: "absolute", left: 0, right: 0, bottom: 0, padding: "28px 10px 8px", background: "linear-gradient(to top, rgba(0,0,0,.82) 0%, rgba(0,0,0,.55) 55%, rgba(0,0,0,0) 100%)", display: "flex", flexDirection: "column", gap: 2, minWidth: 0 },
  badge: { position: "absolute", top: 8, left: 8, maxWidth: "calc(100% - 16px)", padding: "2px 7px", borderRadius: 999, background: "rgba(17,19,23,.78)", color: "#fff", fontSize: 11, lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  name: { fontWeight: 600, fontSize: 14, lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textShadow: "0 1px 2px rgba(0,0,0,.5)" },
  meta: { fontSize: 11, lineHeight: 1.3, color: "rgba(255,255,255,.72)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  controls: { display: "flex", alignItems: "center", gap: 6, padding: "8px 10px 0", flexWrap: "wrap" },
  chip: { font: "inherit", fontSize: 12, padding: "3px 11px", borderRadius: 999, border: 0, cursor: "pointer" },
  sort: { font: "inherit", fontSize: 12, padding: "2px 4px", border: 0, background: "transparent", cursor: "pointer" },
  sourcesPanel: { padding: "8px 10px", borderBottom: `1px solid ${tok.border}`, display: "flex", flexDirection: "column", gap: 6 },
  sourceInput: { flex: 1, minWidth: 160, font: "inherit", fontSize: 12, padding: "4px 8px", borderRadius: 6, border: `1px solid ${tok.border}`, background: "transparent", color: "inherit" }
};
var SHELF_CSS = `
[data-view="shelf"] .dgs-tile img { transition: transform .25s ease; }
[data-view="shelf"] .dgs-tile:hover img, [data-view="shelf"] .dgs-tile:focus-visible img { transform: scale(1.05); }
[data-view="shelf"] .dgs-tile:focus-visible { outline: 2px solid var(--dsw-alias-interactive-border-focus, #4c8bf5); outline-offset: 2px; }
[data-view="shelf"] .dgs-chip { background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,.12)); color: var(--dsw-alias-label-primary, inherit); }
[data-view="shelf"] .dgs-chip[aria-pressed="true"] { background: var(--dsw-alias-label-primary, #222); color: var(--dsw-alias-bg-base, #fff); font-weight: 600; }
[data-view="shelf"] .dgs-sort { color: var(--dsw-alias-label-secondary, #888); }
[data-view="shelf"] .dgs-sort[aria-pressed="true"] { color: var(--dsw-alias-label-primary, inherit); font-weight: 600; }
`;
function when(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(void 0, { month: "short", day: "numeric" });
}
function ShelfCard({ game, sessionId, readBytes, t, open }) {
  const fileUrl = useFileUrl(readBytes, sessionId, game.online ? void 0 : game.cover, game.updatedAt);
  const url = game.online ? game.cover : fileUrl;
  const screenshot = game.cover !== void 0 && /\.jpe?g(\?|$)/iu.test(game.cover);
  const meta = [
    game.dimension === "3d" ? "3D" : game.dimension === "2d" ? "2D" : "",
    game.built ? "" : t("shelf.notBuilt"),
    game.versions > 0 ? t("shelf.versions", { count: String(game.versions) }) : "",
    when(game.updatedAt)
  ].filter(Boolean).join(" \xB7 ");
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "dgs-tile", style: shelfStyle.tile, onClick: () => {
    open(game);
  }, title: t("shelf.play", { title: game.title }), "aria-label": t("shelf.play", { title: game.title }), "data-project": game.project, children: [
    !screenshot && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: shelfStyle.artBackdrop }),
    url && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("img", { src: url, alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", style: screenshot ? shelfStyle.shot : shelfStyle.art }),
    game.online && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: shelfStyle.badge, children: t("shelf.onlineBadge", { source: game.online.sourceName }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: shelfStyle.caption, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: shelfStyle.name, children: game.title }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: shelfStyle.meta, children: meta })
    ] })
  ] });
}
function ShelfTab(props) {
  const { useTabInfo, t, shelfSession, readBytes, listDir, runCommand, useSessions } = props;
  const { tab } = useTabInfo();
  const sessionId = shelfSession || props.sessionId;
  const cwd = useSessions ? useSessions((sessions) => sessions?.byId?.[sessionId]?.cwd) : void 0;
  const [version, setVersion] = (0, import_react.useState)(0);
  const [scan, setScan] = (0, import_react.useState)();
  const visible = tab?.visible !== false;
  const [filter, setFilter] = (0, import_react.useState)("all");
  const [onlineOnly, setOnlineOnly] = (0, import_react.useState)(false);
  const [sort, setSort] = (0, import_react.useState)("recent");
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [exportingWall, setExportingWall] = (0, import_react.useState)(false);
  const [publishingWall, setPublishingWall] = (0, import_react.useState)(false);
  const [confirmPublishWall, setConfirmPublishWall] = (0, import_react.useState)(false);
  const [wallPublished, setWallPublished] = (0, import_react.useState)(null);
  const [notice, setNotice] = (0, import_react.useState)();
  const [showSources, setShowSources] = (0, import_react.useState)(false);
  const [sourceInput, setSourceInput] = (0, import_react.useState)("");
  const [addingSource, setAddingSource] = (0, import_react.useState)(false);
  const [localSources, setLocalSources] = (0, import_react.useState)(() => loadStoredSources());
  const [workspaceSources, setWorkspaceSources] = (0, import_react.useState)([]);
  const [feedStates, setFeedStates] = (0, import_react.useState)(() => loadFeedCache());
  const [loadingSourceIds, setLoadingSourceIds] = (0, import_react.useState)({});
  const [playingOnline, setPlayingOnline] = (0, import_react.useState)(null);
  const lastRefreshRef = (0, import_react.useRef)(void 0);
  const sources = (0, import_react.useMemo)(() => mergeSources(localSources, workspaceSources), [localSources, workspaceSources]);
  (0, import_react.useEffect)(() => {
    if (!visible) setPlayingOnline(null);
  }, [visible]);
  (0, import_react.useEffect)(() => {
    const listener = () => {
      setVersion((value) => value + 1);
    };
    refreshBus.addEventListener("refresh", listener);
    return () => {
      refreshBus.removeEventListener("refresh", listener);
    };
  }, []);
  (0, import_react.useEffect)(() => {
    if (!sessionId || !cwd || !visible) return;
    const controller = new AbortController();
    const read = async (path, signal) => new TextDecoder().decode((await readBytes(sessionId, path, signal)).data);
    scanShelf((path, signal) => listDir(sessionId, path, signal), read, cwd, controller.signal).then((result) => {
      if (!controller.signal.aborted) setScan(result);
    }).catch(() => {
      if (!controller.signal.aborted) setScan({ games: [], partial: true });
    });
    read(join(cwd, WORKSPACE_SOURCES_FILE), controller.signal).then((text) => {
      if (!controller.signal.aborted) setWorkspaceSources(parseWorkspaceSources(text));
    }).catch(() => {
      if (!controller.signal.aborted) setWorkspaceSources([]);
    });
    return () => {
      controller.abort();
    };
  }, [sessionId, cwd, visible, version, readBytes, listDir]);
  const refreshFeeds = (0, import_react.useCallback)(async (targetSources) => {
    if (targetSources.length === 0) return;
    lastRefreshRef.current = Date.now();
    const loadingFlags = {};
    for (const s2 of targetSources) loadingFlags[s2.id] = true;
    setLoadingSourceIds((prev) => ({ ...prev, ...loadingFlags }));
    const results = await Promise.all(targetSources.map((source) => refreshSubscribedSource(source, feedStates[source.id])));
    setFeedStates((prev) => {
      const next = { ...prev };
      for (const res of results) next[res.sourceId] = res;
      saveFeedCache(next);
      return next;
    });
    setLoadingSourceIds((prev) => {
      const next = { ...prev };
      for (const s2 of targetSources) delete next[s2.id];
      return next;
    });
  }, [feedStates]);
  (0, import_react.useEffect)(() => {
    if (!visible || sources.length === 0) return;
    if (shouldAutoRefresh(lastRefreshRef.current)) {
      void refreshFeeds(sources);
    }
    const timer = setInterval(() => {
      void refreshFeeds(sources);
    }, AUTO_REFRESH_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [visible, sources, refreshFeeds]);
  const addSource = (0, import_react.useCallback)(async () => {
    const raw = sourceInput.trim();
    if (!raw) return;
    if (sources.length >= MAX_SOURCES) {
      setNotice({ kind: "error", text: `Maximum of ${MAX_SOURCES} sources reached.` });
      return;
    }
    setAddingSource(true);
    setNotice(void 0);
    try {
      const { source, feed } = await discoverAndFetchSource(raw);
      setLocalSources((prev) => {
        const filtered = prev.filter((item) => item.id !== source.id);
        const next = [source, ...filtered].slice(0, MAX_SOURCES);
        saveStoredSources(next);
        return next;
      });
      const now = (/* @__PURE__ */ new Date()).toISOString();
      setFeedStates((prev) => {
        const next = {
          ...prev,
          [source.id]: {
            sourceId: source.id,
            name: feed.name,
            ...feed.author ? { author: feed.author } : {},
            updatedAt: feed.updatedAt,
            fetchedAt: now,
            games: feed.games,
            droppedCrossOrigin: feed.droppedCrossOrigin,
            status: "ok"
          }
        };
        saveFeedCache(next);
        return next;
      });
      setSourceInput("");
      setNotice({ kind: "info", text: t("shelf.sourceAdded", { name: feed.name, count: String(feed.games.length) }) });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setAddingSource(false);
    }
  }, [sourceInput, sources.length, t]);
  const removeSource = (0, import_react.useCallback)((sourceId) => {
    setLocalSources((prev) => {
      const next = prev.filter((item) => item.id !== sourceId);
      saveStoredSources(next);
      return next;
    });
    setFeedStates((prev) => {
      const next = { ...prev };
      delete next[sourceId];
      saveFeedCache(next);
      return next;
    });
  }, []);
  const onlineShelfGames = (0, import_react.useMemo)(() => {
    const out = [];
    for (const source of sources) {
      const state = feedStates[source.id];
      if (!state) continue;
      for (const game of state.games) {
        out.push(onlineGameToShelfGame(game));
      }
    }
    return out;
  }, [sources, feedStates]);
  const allGames = (0, import_react.useMemo)(() => mergeShelfGames(scan?.games ?? [], onlineShelfGames), [scan, onlineShelfGames]);
  const shown = (0, import_react.useMemo)(() => viewGames(allGames, filter, sort, onlineOnly), [allGames, filter, sort, onlineOnly]);
  const counts = (0, import_react.useMemo)(() => dimensionCounts(allGames, onlineOnly), [allGames, onlineOnly]);
  const localProjects = (0, import_react.useMemo)(() => localWallProjects(shown), [shown]);
  const builtLocalCount = (0, import_react.useMemo)(() => builtLocalGamesCount(shown), [shown]);
  const open = (0, import_react.useCallback)((game) => {
    if (game.online) {
      setPlayingOnline(game);
      return;
    }
    tab.actions.openResource(studioAddress(sessionId, game.project));
  }, [tab, sessionId]);
  const exportWall = (0, import_react.useCallback)(async () => {
    setBusy(true);
    setExportingWall(true);
    setNotice(void 0);
    try {
      const lang = t("shelf.refresh") === "\u5237\u65B0" ? "zh" : "en";
      const result = await runCommand(sessionId, `wall ${JSON.stringify({ projects: localProjects, lang })}`);
      if (!result.ok) {
        setNotice({ kind: "error", text: t("shelf.exportFailed", { message: result.text }) });
        return;
      }
      const wall = JSON.parse(result.text);
      const text = t("shelf.exported", { file: wall.file, count: String(wall.games), size: `${(wall.bytes / 1048576).toFixed(1)} MB` });
      setNotice({ kind: "info", text: wall.skipped.length > 0 ? `${text} ${t("shelf.exportSkipped", { count: String(wall.skipped.length) })}` : text });
    } finally {
      setExportingWall(false);
      setBusy(false);
    }
  }, [runCommand, sessionId, localProjects, t]);
  const publishWall = (0, import_react.useCallback)(async () => {
    setBusy(true);
    setPublishingWall(true);
    setNotice(void 0);
    try {
      const lang = t("shelf.refresh") === "\u5237\u65B0" ? "zh" : "en";
      const result = await runCommand(sessionId, `publish ${JSON.stringify({ wall: true, projects: localProjects, lang })}`);
      if (!result.ok) {
        setNotice({ kind: "error", text: commandErrorCopy(result.text, t) });
        return;
      }
      const published = JSON.parse(result.text);
      setWallPublished(published);
    } finally {
      setPublishingWall(false);
      setBusy(false);
    }
  }, [runCommand, sessionId, localProjects, t]);
  const chip = (value, label) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "button",
    {
      type: "button",
      className: "dgs-chip",
      "aria-pressed": filter === value,
      style: shelfStyle.chip,
      onClick: () => {
        setFilter(value);
      },
      children: [
        label,
        " ",
        counts[value]
      ]
    },
    value
  );
  const order = (value, label) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "button",
    {
      type: "button",
      className: "dgs-sort",
      "aria-pressed": sort === value,
      style: shelfStyle.sort,
      onClick: () => {
        setSort(value);
      },
      children: label
    },
    value
  );
  if (playingOnline && playingOnline.online && visible) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.root, "data-plugin": "czm-dsh-game-studio", "data-view": "shelf", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.bar, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
          setPlayingOnline(null);
        }, children: t("shelf.backToWall") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.title, title: playingOnline.title, children: playingOnline.title }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("shelf.onlineFrom", { host: playingOnline.online.sourceHost }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href: playingOnline.online.url, target: "_blank", rel: "noopener noreferrer", style: { ...s.button, textDecoration: "none" }, children: t("shelf.openExternal") })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: playingOnline.orientation === "landscape" ? { ...s.stage, flex: "none", aspectRatio: "16 / 9", minHeight: 0 } : s.stage, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "iframe",
        {
          src: playingOnline.online.url,
          title: playingOnline.title,
          style: s.frame,
          sandbox: "allow-scripts",
          referrerPolicy: "no-referrer"
        },
        playingOnline.online.url
      ) })
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.root, "data-plugin": "czm-dsh-game-studio", "data-view": "shelf", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: SHELF_CSS }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.bar, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.title, children: t("shelf.title") }),
      (scan || onlineShelfGames.length > 0) && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("shelf.count", { count: String(shown.length) }) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, "aria-pressed": showSources, onClick: () => {
        setShowSources((v) => !v);
      }, children: sources.length > 0 ? t("shelf.sourcesCount", { count: String(sources.length) }) : t("shelf.sources") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
        setVersion((value) => value + 1);
        void refreshFeeds(sources);
      }, children: t("shelf.refresh") }),
      scan && scan.games.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: s.button,
            disabled: busy || builtLocalCount === 0,
            title: t("shelf.exportHint"),
            onClick: () => {
              void exportWall();
            },
            children: exportingWall ? t("shelf.exporting") : t("shelf.export")
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            style: s.button,
            disabled: busy || builtLocalCount === 0,
            title: t("shelf.publishHint"),
            onClick: () => {
              setConfirmPublishWall((v) => !v);
            },
            children: publishingWall ? t("shelf.publishing") : t("shelf.publish")
          }
        )
      ] })
    ] }),
    showSources && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: shelfStyle.sourcesPanel, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            type: "text",
            value: sourceInput,
            onChange: (e) => {
              setSourceInput(e.target.value);
            },
            onKeyDown: (e) => {
              if (e.key === "Enter") void addSource();
            },
            placeholder: t("shelf.sourcePlaceholder"),
            style: shelfStyle.sourceInput,
            disabled: addingSource
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, disabled: addingSource || !sourceInput.trim(), onClick: () => {
          void addSource();
        }, children: addingSource ? t("shelf.sourceAdding") : t("shelf.sourceAdd") })
      ] }),
      sources.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.small, children: t("shelf.sourceEmpty") }) : sources.map((source) => {
        const st = feedStates[source.id];
        const isLoading = Boolean(loadingSourceIds[source.id]);
        const count = st?.games.length ?? 0;
        const updated = st?.fetchedAt ? clock(st.fetchedAt) : "";
        const statusText = isLoading ? t("shelf.sourceStatusLoading") : st?.status === "error" ? t("shelf.sourceStatusError", { reason: st.error ?? "" }) : t("shelf.sourceStatusOk");
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.row, fontSize: 12, flexWrap: "wrap" }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, children: st?.name ?? source.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("shelf.count", { count: String(count) }) }),
          updated && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("shelf.sourceUpdated", { time: updated }) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { ...s.small, color: st?.status === "error" ? tok.danger : tok.muted }, children: statusText }),
          source.fromWorkspace && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: s.small, children: t("shelf.sourceFromWorkspace") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { flex: 1 } }),
          !source.fromWorkspace && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
            removeSource(source.id);
          }, children: t("shelf.sourceRemove") })
        ] }, source.id);
      })
    ] }),
    confirmPublishWall && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.hint, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: t("tab.publishConfirmHint") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          style: s.button,
          disabled: busy,
          onClick: () => {
            setConfirmPublishWall(false);
            void publishWall();
          },
          children: t("tab.publishConfirmYes")
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          style: s.button,
          disabled: busy,
          onClick: () => {
            setConfirmPublishWall(false);
          },
          children: t("tab.publishCancel")
        }
      )
    ] }),
    wallPublished && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: { ...s.hint, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { color: tok.text }, children: t("shelf.published", { url: wallPublished.url }) }),
      wallPublished.status === "building" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("tab.publishDeploying") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          style: s.button,
          onClick: () => {
            void navigator.clipboard?.writeText(wallPublished.url).catch(() => void 0);
          },
          children: t("tab.shareCopy")
        }
      )
    ] }),
    notice && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: notice.kind === "error" ? s.error : s.hint, children: notice.text }),
    (!sessionId || !cwd) && allGames.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: t("shelf.noSession") }) : scan === void 0 && sessionId && cwd && allGames.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: t("shelf.scanning") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      scan?.partial && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: s.hint, children: t("shelf.partial") }),
      allGames.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: { ...s.hint, borderBottom: 0 }, children: t("shelf.empty") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: shelfStyle.controls, children: [
          chip("all", t("shelf.all")),
          counts["2d"] > 0 && chip("2d", "2D"),
          counts["3d"] > 0 && chip("3d", "3D"),
          onlineShelfGames.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "button",
            {
              type: "button",
              className: "dgs-chip",
              "aria-pressed": onlineOnly,
              style: shelfStyle.chip,
              onClick: () => {
                setOnlineOnly((v) => !v);
              },
              children: [
                t("shelf.online"),
                " ",
                onlineShelfGames.length
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { flex: 1 } }),
          order("recent", t("shelf.sortRecent")),
          order("versions", t("shelf.sortVersions")),
          order("name", t("shelf.sortName"))
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: shelfStyle.scroll, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: shelfStyle.grid, children: shown.map((game) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ShelfCard, { game, sessionId, readBytes, t, open }, game.project)) }) })
      ] })
    ] })
  ] });
}
function ShelfIcon(props) {
  const size = props?.size ?? 16;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.6", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7 8h10a4 4 0 0 1 4 4v2.5a2.5 2.5 0 0 1-4.6 1.4L15 14H9l-1.4 1.9A2.5 2.5 0 0 1 3 14.5V12a4 4 0 0 1 4-4z" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M8 10.5v3M6.5 12h3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "15.5", cy: "11.5", r: ".6", fill: "currentColor" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "17", cy: "13", r: ".6", fill: "currentColor" })
  ] });
}
function StudioRow(props) {
  const { phase, block, sessionId, t, openStudio, toolName } = props;
  const firstPhase = (0, import_react.useRef)(phase);
  const meta = phase === "result" ? block?.meta : void 0;
  const project = meta?.studio === 1 ? meta.project : void 0;
  const failed = phase === "result" && block?.isError === true;
  (0, import_react.useEffect)(() => {
    if (phase !== "result" || firstPhase.current === "result" || project === void 0 || failed) return;
    announceRefresh(project);
    openStudio(sessionId, project);
  }, [phase, project, failed, sessionId, openStudio]);
  const label = failed ? t("row.failed") : phase !== "result" ? t("row.running") : toolName === "game_studio_create" ? t("row.create") : toolName === "game_studio_build" ? t("row.build") : toolName === "game_studio_generate_asset" ? meta?.job ? t("row.background", { provider: providerName(meta.provider ?? ""), count: String(meta.count ?? 0) }) : t("row.candidates", { count: String(meta?.candidates?.length ?? 0) }) : toolName === "game_studio_apply_asset" ? t("row.apply") : toolName === "game_studio_revert_asset" ? t("row.revert") : toolName === "game_studio_publish" ? t("row.publish") : t("row.export");
  const detail = failed ? (block.content ?? []).map((item) => item.type === "text" ? item.text : "").join(" ").slice(0, 240) : "";
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { style: s.row, "data-tool": toolName, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { "aria-hidden": true, children: "\u{1F3AE}" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: label }),
    detail && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { ...s.small, color: tok.danger }, children: detail }),
    project && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", style: s.button, onClick: () => {
      openStudio(sessionId, project);
    }, children: t("row.open") })
  ] });
}
var inject = ["slots", "locale", "remote", "remote.workspaceFiles", "remote.commands", "sidebarRight", "sidebarRightTabs"];
function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "czm-dsh-game-studio: dictionaries");
  const t = ctx.locale.bind(NS);
  const openStudio = (sessionId, project) => {
    ctx.sidebarRight.openResource(studioAddress(sessionId, project));
  };
  const readBytes = async (sessionId, path, signal) => {
    const result = await ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, signal);
    if (!result.ok) throw new Error(`${result.error?.message ?? "read failed"} (${path})`);
    return result.value;
  };
  const runCommand = async (sessionId, input) => {
    try {
      const result = await ctx.remote.commands.execute(sessionId, `/game-studio ${input}`, []);
      if (!result.ok) return { ok: false, text: `${result.error.message} (${result.error.code})` };
      const value = result.value?.result ?? result.value;
      if (value === void 0) return { ok: false, text: "The /game-studio command is not available in this session" };
      return { ok: value.kind === "success", text: String(value.text ?? "") };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  };
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ID,
    kind: KIND,
    patterns: ["dsh-resource://game-studio/**"],
    priority: "extension",
    canOpen: (address) => parseStudioAddress(address) !== void 0,
    title: (address) => {
      const target = parseStudioAddress(address);
      return t("tab.title", { name: target ? baseName(target.project) : "game" });
    }
  }), "czm-dsh-game-studio: tab type");
  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: ID,
    locale: NS,
    inject: () => ({ readBytes, runCommand })
  }, StudioTab)), "czm-dsh-game-studio: tab body");
  const listDir = async (sessionId, path, signal) => {
    const result = await ctx.remote.workspaceFiles.list(sessionId, path, signal);
    if (!result.ok) throw new Error(`${result.error?.message ?? "list failed"} (${path})`);
    return { entries: result.value.entries ?? [], truncated: result.value.truncated === true };
  };
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SHELF_ID,
    kind: SHELF_KIND,
    title: () => t("shelf.title"),
    guide: [{ id: "shelf", order: 60, title: () => t("guide.title"), description: () => t("guide.description"), icon: ShelfIcon }]
  }), "czm-dsh-game-studio: shelf type");
  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: SHELF_ID,
    locale: NS,
    inject: (sessionId) => ({ shelfSession: typeof sessionId === "string" ? sessionId : "", readBytes, listDir, runCommand })
  }, ShelfTab)), "czm-dsh-game-studio: shelf body");
  for (const tool of TOOLS) {
    ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
      name: "tool.call.toolview",
      key: tool,
      locale: NS,
      inject: () => ({ openStudio })
    }, StudioRow));
  }
}

return module.exports; } });
