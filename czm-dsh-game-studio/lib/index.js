// src/index.ts
import { readFile as readFile13 } from "node:fs/promises";
import { basename as basename6, relative as relative3 } from "node:path";
import { createRequire as createRequire4 } from "node:module";
// DSH 把 @deepseek-ai/dsh-tools 内联进 app.asar，磁盘上的插件用裸包名解析不到，
// 只能到宿主的加载上下文（asar 内）解析；解析失败直接报错，不静默降级。
var require4 = createRequire4(import.meta.url);
function resolveRuntimePackage(name, hostId) {
  try {
    return require4.resolve(name, { paths: [process.execPath, process.cwd()] });
  } catch (error) {
    throw new Error(
      `[${hostId}] 无法从 DSH 宿主解析 ${name}：${error?.message ?? error}。` +
        `插件必须与 DSH 桌面端同版本安装（当前 DSH 内联的是另一版本）；请重装本插件或升级 DSH。`,
    );
  }
}
var defineTool = require4(
  resolveRuntimePackage("@deepseek-ai/dsh-tools", "czm-dsh-game-studio"),
).defineTool;

// src/assets.ts
import { copyFile, readdir as readdir4, readFile as readFile7, rm as rm3 } from "node:fs/promises";
import { basename as basename2, extname as extname3, join as join7 } from "node:path";

// src/build.ts
import { readFile as readFile4 } from "node:fs/promises";
import { join as join3 } from "node:path";

// src/project.ts
import { cp, mkdir as mkdir2, readdir, readFile as readFile2, rm, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

// src/util.ts
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
var StudioError = class extends Error {
  code;
  constructor(message, code = "STUDIO_ERROR") {
    super(message);
    this.name = "StudioError";
    this.code = code;
  }
};
async function readJson(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new StudioError(`File not found: ${path}`, "NOT_FOUND");
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new StudioError(`Invalid JSON in ${path}`, "BAD_JSON");
  }
}
async function writeFileAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, data);
  await rename(temp, path);
}
async function writeJson(path, value) {
  await writeFileAtomic(path, `${JSON.stringify(value, void 0, 2)}
`);
}
function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
function shortId() {
  return `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}
function resolveInside(cwd, path) {
  const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  const rel = relative(cwd, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new StudioError(`Path must stay inside the session working directory (${cwd}): ${path}`, "OUTSIDE_WORKSPACE");
  }
  return target;
}
function num(value, digits = 3) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}
function compact(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== void 0));
}
function mimeOf(path) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  throw new StudioError(`Unsupported asset type: ${path} (use png, jpg, webp or svg)`, "BAD_ASSET");
}
var queues = /* @__PURE__ */ new Map();
function serialized(key, task) {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => void 0).then(task);
  queues.set(key, next);
  return next;
}

// src/project.ts
var TEMPLATES = ["collector", "voxel"];
var TEMPLATE_LICENSE = "MIT (bundled template art, original to czm-dsh-game-studio)";
var RUNTIMES = ["three"];
var ORIENTATIONS = ["portrait", "landscape"];
var TEMPLATE_ROOT = fileURLToPath(new URL("../template/", import.meta.url));
function templateDir(template) {
  return join(TEMPLATE_ROOT, template);
}
var paths = {
  manifest: (dir) => join(dir, "game.json"),
  code: (dir) => join(dir, "game.js"),
  ledger: (dir) => join(dir, "assets", "ASSETS.json"),
  studio: (dir) => join(dir, ".studio"),
  state: (dir) => join(dir, ".studio", "state.json"),
  candidates: (dir, slot) => join(dir, ".studio", "candidates", slot),
  history: (dir, slot) => join(dir, ".studio", "history", slot),
  /** Content-addressed copies of every recorded asset version, so later edits stay revertible. */
  snapshots: (dir) => join(dir, ".studio", "snapshots"),
  versions: (dir) => join(dir, ".studio", "versions"),
  jobs: (dir) => join(dir, ".studio", "jobs"),
  codexRun: (dir, run) => join(dir, ".studio", "codex", run),
  playtests: (dir) => join(dir, ".studio", "playtest"),
  renders: (dir) => join(dir, ".studio", "renders"),
  /** The shelf's cover picture: the mid-game screenshot of the latest full playtest. */
  cover: (dir) => join(dir, ".studio", "cover.jpg"),
  artifact: (dir) => join(dir, "dist", "index.html"),
  published: (dir) => join(dir, ".studio", "published.json"),
  exportDir: (dir) => join(dir, "export")
};
var TEMPLATE_FILES = ["game.js", "game.json", "assets"];
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
async function snapshotAsset(dir, file) {
  const data = await readFile2(join(dir, file));
  const hash = sha256(data);
  const target = join(paths.snapshots(dir), `${hash}${extname(file)}`);
  if (!await exists(target)) await writeFileAtomic(target, data);
  return hash;
}
var SLOT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/u;
function placeholderSvg(label, transparent, [width, height]) {
  const hue = [...label].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 360, 7);
  const initial = escapeXml([...label.trim()][0] ?? "?");
  const r = Math.round(Math.min(width, height) * 0.42);
  const shape = transparent ? `<circle cx="${width / 2}" cy="${height / 2}" r="${r}" fill="hsl(${hue} 60% 62%)" stroke="hsl(${hue} 45% 28%)" stroke-width="${Math.max(4, Math.round(r / 12))}"/>` : `<rect width="${width}" height="${height}" fill="hsl(${hue} 30% 78%)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><!-- Placeholder for "${escapeXml(label)}"; draw over this file or generate art for the slot. -->${shape}<text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${Math.round(Math.min(width, height) * 0.36)}" fill="hsl(${hue} 45% 22%)">${initial}</text></svg>
`;
}
function escapeXml(text) {
  return text.replace(/[&<>"]/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
function checkSize(slot, size) {
  if (size === void 0) return void 0;
  if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => Number.isInteger(n) && n >= 32 && n <= 2048)) {
    throw new StudioError(`Slot "${slot}": size must be [width, height] in whole pixels between 32 and 2048`, "BAD_SLOTS");
  }
  return [size[0], size[1]];
}
async function createProject(dir, options) {
  const template = options.template ?? "collector";
  if (!TEMPLATES.includes(template)) throw new StudioError(`Unknown template "${template}". Available: ${TEMPLATES.join(", ")}`, "BAD_TEMPLATE");
  if (options.orientation !== void 0 && !ORIENTATIONS.includes(options.orientation)) {
    throw new StudioError(`Unknown orientation "${options.orientation}". Available: ${ORIENTATIONS.join(", ")}`, "BAD_ORIENTATION");
  }
  if (await exists(paths.manifest(dir))) throw new StudioError(`A game already exists at ${dir}; pick another folder or edit that one`, "EXISTS");
  if (await exists(dir) && (await readdir(dir)).length > 0) throw new StudioError(`Folder ${dir} is not empty; pick a new folder name`, "NOT_EMPTY");
  const manifest = await readJson(join(templateDir(template), "game.json"));
  const drawn = /* @__PURE__ */ new Map();
  const dropped = [];
  for (const [slot, request] of Object.entries(options.slots ?? {})) {
    if (!SLOT_NAME.test(slot)) throw new StudioError(`Slot name "${slot}" must be letters, digits or _ and start with a letter (e.g. "card", "gem_red", "cardArt")`, "BAD_SLOTS");
    const clash = Object.keys(manifest.slots).find((other) => other !== slot && other.toLowerCase() === slot.toLowerCase());
    if (clash) throw new StudioError(`Slot names "${slot}" and "${clash}" differ only in case; pick another name`, "BAD_SLOTS");
    const existing = manifest.slots[slot];
    if (request === null) {
      if (existing) {
        dropped.push(existing.file);
        delete manifest.slots[slot];
      }
      continue;
    }
    const wanted = typeof request === "string" ? { label: request } : request;
    if (typeof wanted !== "object" || Array.isArray(wanted)) throw new StudioError(`Slot "${slot}" must be a name, an object or null`, "BAD_SLOTS");
    const label = typeof wanted.label === "string" && wanted.label.trim() ? wanted.label.trim().slice(0, 40) : void 0;
    const size = checkSize(slot, wanted.size);
    if (existing && wanted.transparent === void 0 && size === void 0) {
      if (label) existing.label = label;
      continue;
    }
    const transparent = wanted.transparent ?? existing?.transparent ?? true;
    const spec = {
      file: `assets/${slot}.svg`,
      label: label ?? existing?.label ?? slot,
      size: size ?? existing?.size ?? (transparent ? [256, 256] : [512, 512]),
      transparent
    };
    if (existing && existing.file !== spec.file) dropped.push(existing.file);
    manifest.slots[slot] = spec;
    drawn.set(slot, spec);
  }
  if (Object.keys(manifest.slots).length === 0) throw new StudioError("A game needs at least one asset slot", "BAD_SLOTS");
  if (Object.keys(manifest.slots).length > 12) throw new StudioError("At most 12 asset slots", "BAD_SLOTS");
  await mkdir2(dir, { recursive: true });
  for (const name2 of TEMPLATE_FILES) {
    await cp(join(templateDir(template), name2), join(dir, name2), { recursive: true });
  }
  for (const file of dropped) await rm(join(dir, file), { force: true });
  for (const spec of drawn.values()) await writeFileAtomic(join(dir, spec.file), placeholderSvg(spec.label, spec.transparent, spec.size));
  manifest.title = options.title.trim() || manifest.title;
  if (options.style?.trim()) manifest.style = options.style.trim();
  if (options.orientation === "landscape") manifest.orientation = "landscape";
  await writeJson(paths.manifest(dir), manifest);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const assets = {};
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    assets[slot] = {
      slot,
      file: spec.file,
      source: "template",
      appliedAt: now,
      license: TEMPLATE_LICENSE,
      sha256: await snapshotAsset(dir, spec.file)
    };
  }
  const ledger = { schema: 1, assets };
  await writeJson(paths.ledger(dir), ledger);
  return manifest;
}
async function unnamedSlots(manifest) {
  const original = await readJson(join(templateDir(manifest.template), "game.json")).catch(() => null);
  if (!original?.slots) return [];
  return Object.entries(manifest.slots).filter(([slot, spec]) => original.slots[slot] !== void 0 && spec.label === original.slots[slot].label).map(([slot]) => slot);
}
async function loadManifest(dir) {
  const manifest = await readJson(paths.manifest(dir));
  if (manifest === null || typeof manifest !== "object" || manifest.schema !== 1 || typeof manifest.slots !== "object") {
    throw new StudioError(`${paths.manifest(dir)} is not a czm-dsh-game-studio manifest (schema 1)`, "BAD_MANIFEST");
  }
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    if (typeof spec?.file !== "string" || spec.file.includes("..")) throw new StudioError(`Slot "${slot}" has an invalid file path`, "BAD_MANIFEST");
  }
  manifest.rules ??= {};
  return manifest;
}
async function loadLedger(dir) {
  try {
    return await readJson(paths.ledger(dir));
  } catch (error) {
    if (error instanceof StudioError && error.code === "NOT_FOUND") return { schema: 1, assets: {} };
    throw error;
  }
}
function requireSlot(manifest, slot) {
  const spec = manifest.slots[slot];
  if (spec === void 0) throw new StudioError(`Unknown slot "${slot}". Slots: ${Object.keys(manifest.slots).join(", ")}`, "BAD_SLOT");
  return spec;
}

// src/versions.ts
import { readdir as readdir2, readFile as readFile3, rm as rm2, stat as stat2 } from "node:fs/promises";
import { extname as extname2, join as join2 } from "node:path";
var MAX_VERSIONS = 40;
async function projectFiles(dir) {
  const files = ["game.js", "game.json"];
  for (const name2 of await readdir2(join2(dir, "assets"))) files.push(`assets/${name2}`);
  return files;
}
async function storeFile(dir, file) {
  const data = await readFile3(join2(dir, file));
  const hash = sha256(data);
  const target = join2(paths.snapshots(dir), `${hash}${extname2(file)}`);
  try {
    await stat2(target);
  } catch {
    await writeFileAtomic(target, data);
  }
  return hash;
}
async function listVersions(dir) {
  let names;
  try {
    names = await readdir2(paths.versions(dir));
  } catch {
    return [];
  }
  const metas = await Promise.all(names.filter((name2) => /^\d+\.json$/u.test(name2)).map((name2) => readJson(join2(paths.versions(dir), name2)).catch(() => void 0)));
  return metas.filter((meta) => meta !== void 0).sort((a, b) => b.number - a.number);
}
function recordVersion(dir, build, note) {
  return serialized(`${dir}\0versions`, async () => {
    const versions = await listVersions(dir);
    if (versions[0]?.buildId === build.buildId) return null;
    const files = {};
    for (const file of await projectFiles(dir)) files[file] = await storeFile(dir, file);
    const meta = {
      number: (versions[0]?.number ?? 0) + 1,
      buildId: build.buildId,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      note: note.trim().slice(0, 120) || "Built",
      title: build.title,
      bytes: build.bytes,
      files
    };
    await writeJson(join2(paths.versions(dir), `${meta.number}.json`), meta);
    for (const old of versions.slice(MAX_VERSIONS - 1)) await rm2(join2(paths.versions(dir), `${old.number}.json`), { force: true });
    return meta;
  });
}
async function restoreFiles(dir, number) {
  const versions = await listVersions(dir);
  const meta = versions.find((version) => version.number === number);
  if (meta === void 0) throw new StudioError(`There is no version ${number}; versions kept: ${versions.map((v) => v.number).join(", ") || "none"}`, "NO_VERSION");
  const contents = [];
  for (const [file, hash] of Object.entries(meta.files)) {
    if (file.includes("..")) throw new StudioError(`Version ${number} lists an invalid path`, "BAD_VERSION");
    try {
      contents.push([file, await readFile3(join2(paths.snapshots(dir), `${hash}${extname2(file)}`))]);
    } catch {
      throw new StudioError(`Version ${number} is incomplete (${file} is missing from the snapshot store)`, "BAD_VERSION");
    }
  }
  for (const name2 of await readdir2(join2(dir, "assets"))) {
    if (!(`assets/${name2}` in meta.files)) await rm2(join2(dir, "assets", name2), { force: true });
  }
  for (const [file, data] of contents) await writeFileAtomic(join2(dir, file), data);
  return meta;
}

// src/build.ts
var MAX_ARTIFACT_BYTES = 24 * 1024 * 1024;
var CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'none'",
  "form-action 'none'"
].join("; ");
var STYLE = "html,body{margin:0;width:100%;height:100%;height:100dvh;overflow:hidden;background:#000;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;overscroll-behavior:none}canvas{display:block;width:100vw;height:100vh;height:100dvh;touch-action:none;outline:none;-webkit-tap-highlight-color:transparent}";
var RUNTIME_FILES = {
  // Built by scripts/build.mjs; resolves from src/, lib/, and plugins/game-studio/scripts/.
  three: [
    new URL("../lib/vendor/three.js", import.meta.url),
    new URL("../vendor/three.js", import.meta.url)
  ]
};
async function readRuntimeScript(id) {
  if (!RUNTIMES.includes(id)) {
    throw new StudioError(`Unknown runtime "${id}" in game.json; available: ${RUNTIMES.join(", ")}`, "BAD_MANIFEST");
  }
  for (const url of RUNTIME_FILES[id]) {
    try {
      return await readFile4(url, "utf8");
    } catch {
    }
  }
  throw new StudioError(`Runtime "${id}" is missing from this czm-dsh-game-studio install`, "MISSING_RUNTIME");
}
async function runtimeScripts(manifest) {
  const scripts = [];
  for (const id of manifest.runtime ?? []) {
    scripts.push(await readRuntimeScript(id));
  }
  return scripts;
}
async function runtimeTag(id) {
  return `<script>${inlineSafe(await readRuntimeScript(id))}</script>`;
}
function inlineSafe(text) {
  return text.replace(/<\/(script)/giu, "<\\/$1").replace(/<!--/gu, "<\\!--");
}
function escapeHtml(text) {
  return text.replace(/[&<>"]/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
async function renderHtml(dir, manifest) {
  const assets = {};
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    const path = join3(dir, spec.file);
    let bytes;
    try {
      bytes = await readFile4(path);
    } catch {
      throw new StudioError(`Asset for slot "${slot}" is missing: ${spec.file}`, "MISSING_ASSET");
    }
    assets[slot] = `data:${mimeOf(spec.file)};base64,${bytes.toString("base64")}`;
  }
  let code;
  try {
    code = await readFile4(paths.code(dir), "utf8");
  } catch {
    throw new StudioError(`game.js is missing in ${dir}`, "MISSING_CODE");
  }
  let ledger;
  try {
    ledger = await loadLedger(dir);
  } catch {
    ledger = void 0;
  }
  const game = {
    title: manifest.title,
    rules: manifest.rules,
    slots: Object.fromEntries(Object.entries(manifest.slots).map(([slot, spec]) => [slot, {
      tile: spec.tile === true,
      custom: ledger?.assets[slot] !== void 0 && ledger.assets[slot].source !== "template"
    }])),
    assets
  };
  const runtimes = await runtimeScripts(manifest);
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    `<title>${escapeHtml(manifest.title)}</title>`,
    `<style>${STYLE}</style></head><body><canvas id="game" tabindex="0"></canvas>`,
    ...runtimes.map((script) => `<script>${inlineSafe(script)}</script>`),
    `<script>window.addEventListener("keydown",function(e){if(e.key==="Escape")try{parent.postMessage({type:"dsh-wall-escape"},"*")}catch(_){}});window.GAME=${inlineSafe(JSON.stringify(game))};</script>`,
    `<script>${inlineSafe(code)}</script>`,
    "</body></html>",
    ""
  ].join("\n");
}
async function buildProject(dir, note = "Built") {
  const manifest = await loadManifest(dir);
  const html = await renderHtml(dir, manifest);
  const bytes = Buffer.byteLength(html);
  if (bytes > MAX_ARTIFACT_BYTES) {
    throw new StudioError(`Build is ${(bytes / 1048576).toFixed(1)} MB; the limit is ${MAX_ARTIFACT_BYTES / 1048576} MB. Use smaller assets.`, "TOO_LARGE");
  }
  await writeFileAtomic(paths.artifact(dir), html);
  const result = {
    artifact: paths.artifact(dir),
    buildId: sha256(html).slice(0, 12),
    bytes,
    title: manifest.title,
    builtAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  await recordVersion(dir, result, note);
  return result;
}

// src/providers/codex.ts
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir as mkdir3, readdir as readdir3, readFile as readFile5, stat as stat3, writeFile as writeFile2 } from "node:fs/promises";
import { delimiter, isAbsolute as isAbsolute2, join as join4 } from "node:path";
var CODEX_EFFORTS = ["minimal", "low", "medium", "high"];
var IMAGE_FILE = /\.(png|jpe?g|webp)$/iu;
var LOG_LIMIT = 64 * 1024;
var ANSI = /\u001b\[[0-9;?]*[A-Za-z]/gu;
function codexPrompt(prompt, transparent, referenceFile) {
  const format = transparent ? "Square 1024x1024 PNG with a genuinely transparent background (real alpha channel; no white, black or checkerboard backdrop)." : "Landscape 3:2 (about 1536x1024) opaque image that fills the whole frame.";
  return `$imagegen Generate exactly one image with the built-in image_gen tool, then copy the generated file into the current directory as image.png. Do not write or run scripts to inspect or change the image, do not create any other files, and do not ask questions.
Image: ${prompt}
Format: ${format}` + (referenceFile ? `
Reference: ./${referenceFile} is an input picture to follow for the subject's design, colours and style; do not edit, move or return it.` : "");
}
function codexArgs(request) {
  const args = ["exec", "--skip-git-repo-check", "-s", "workspace-write", "-C", request.workDir, "-c", 'approval_policy="never"'];
  if (request.model) args.push("-m", request.model);
  if (request.effort) {
    if (!CODEX_EFFORTS.includes(request.effort)) throw new StudioError(`Unknown Codex reasoning effort "${request.effort}"`, "BAD_CONFIG");
    args.push("-c", `model_reasoning_effort="${request.effort}"`);
  }
  args.push(codexPrompt(request.prompt, request.transparent, request.referenceFile));
  return args;
}
async function isExecutable(path) {
  try {
    await access(path, constants.X_OK);
    return (await stat3(path)).isFile();
  } catch {
    return false;
  }
}
function runQuiet(command, args, timeoutMs) {
  return new Promise((resolve2) => {
    let out = "";
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve2("");
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve2(out);
    });
  });
}
var resolved;
async function resolveCodex(configured) {
  if (configured && (isAbsolute2(configured) || configured.includes("/"))) {
    if (await isExecutable(configured)) return configured;
    throw new StudioError(`Codex CLI not found at ${configured} (plugin option codexPath)`, "NO_CODEX");
  }
  const name2 = configured || "codex";
  resolved ??= (async () => {
    for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
      if (await isExecutable(join4(dir, name2))) return join4(dir, name2);
    }
    if (process.platform === "win32") return void 0;
    const shell = process.env.SHELL || "/bin/sh";
    const lines = (await runQuiet(shell, ["-ilc", `command -v ${name2}`], 1e4)).split("\n").map((line) => line.trim());
    for (const line of lines.reverse()) {
      if (line.startsWith("/") && await isExecutable(line)) return line;
    }
    return void 0;
  })();
  const found = await resolved;
  if (found === void 0) {
    resolved = void 0;
    throw new StudioError("Codex CLI was not found. Install it (npm i -g @openai/codex), sign in with `codex login`, or set the plugin option codexPath to its full path.", "NO_CODEX");
  }
  return found;
}
async function findImage(workDir) {
  const preferred = join4(workDir, "image.png");
  try {
    await stat3(preferred);
    return preferred;
  } catch {
  }
  let newest;
  for (const name2 of await readdir3(workDir)) {
    if (!IMAGE_FILE.test(name2) || name2.startsWith("reference.")) continue;
    const info = await stat3(join4(workDir, name2));
    if (info.isFile() && (newest === void 0 || info.mtimeMs > newest.time)) newest = { path: join4(workDir, name2), time: info.mtimeMs };
  }
  return newest?.path;
}
function tail(text, lines = 6) {
  return text.trim().split("\n").filter((line) => line.trim() !== "").slice(-lines).join(" | ").slice(0, 600);
}
async function codexGenerate(request) {
  await mkdir3(request.workDir, { recursive: true });
  const started = Date.now();
  let log = "";
  const append = (chunk) => {
    log += chunk.toString("utf8");
    if (log.length > LOG_LIMIT * 2) log = log.slice(-LOG_LIMIT);
  };
  const exit = await new Promise((resolve2) => {
    const env = { ...process.env, NO_COLOR: "1" };
    delete env.FORCE_COLOR;
    const child = spawn(request.command, codexArgs(request), { cwd: request.workDir, env, stdio: ["ignore", "pipe", "pipe"] });
    let reason;
    const stop = (why) => {
      reason ??= why;
      child.kill("SIGTERM");
      setTimeout(() => {
        child.kill("SIGKILL");
      }, 5e3).unref();
    };
    const timer = setTimeout(() => {
      stop("timeout");
    }, request.timeoutMs);
    const onAbort = () => {
      stop("aborted");
    };
    if (request.signal.aborted) onAbort();
    else request.signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const finish = (result) => {
      clearTimeout(timer);
      request.signal.removeEventListener("abort", onAbort);
      resolve2({ ...result, ...reason ? { reason } : {} });
    };
    child.on("error", (error) => {
      finish({ code: null, error });
    });
    child.on("close", (code) => {
      finish({ code });
    });
  });
  log = log.replace(ANSI, "");
  await writeFile2(join4(request.workDir, "codex.log"), log.slice(-LOG_LIMIT)).catch(() => void 0);
  if (exit.error) {
    if (exit.error.code === "ENOENT") throw new StudioError(`Codex CLI not found at ${request.command}`, "NO_CODEX");
    throw new StudioError(`Could not start Codex: ${exit.error.message}`, "PROVIDER");
  }
  const file = await findImage(request.workDir);
  if (file === void 0 && exit.reason === "aborted") throw new StudioError("Codex image generation was cancelled", "CANCELLED");
  if (file === void 0 && exit.reason === "timeout") throw new StudioError(`Codex did not finish within ${Math.round(request.timeoutMs / 6e4)} minutes`, "TIMEOUT");
  if (file === void 0) {
    throw new StudioError(`Codex finished (exit ${exit.code}) without saving an image: ${tail(log) || "no output"}`, "PROVIDER");
  }
  const used = /tokens used\s*\n?\s*([\d,]+)/iu.exec(log)?.[1];
  return {
    image: new Uint8Array(await readFile5(file)),
    tokens: used === void 0 ? null : Number(used.replace(/,/gu, "")),
    seconds: Math.round((Date.now() - started) / 1e3)
  };
}

// src/png.ts
import { PNG } from "pngjs";
var ALPHA_SOLID = 16;
function decodePng(buffer) {
  const png = PNG.sync.read(Buffer.from(buffer));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length) };
}
function encodePng(raster) {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.length);
  return new Uint8Array(PNG.sync.write(png, { colorType: 6 }));
}
function checkSprite(raster) {
  const { width, height, data } = raster;
  let transparent = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3];
      if (a < ALPHA_SOLID) {
        transparent++;
        continue;
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const ring = Math.max(1, Math.round(Math.min(width, height) * 0.01));
  let edge = 0, edgeOpaque = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= ring && y >= ring && x < width - ring && y < height - ring) continue;
      edge++;
      if (data[(y * width + x) * 4 + 3] >= ALPHA_SOLID) edgeOpaque++;
    }
  }
  const total = width * height;
  const empty = maxX < 0;
  const bbox = empty ? { x: 0, y: 0, w: 0, h: 0 } : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  const transparentRatio = transparent / total;
  const edgeOpaqueRatio = edge === 0 ? 0 : edgeOpaque / edge;
  const subjectCoverage = bbox.w * bbox.h / total;
  const problems = [];
  if (transparentRatio < 0.05) problems.push("no real transparency: the background is opaque");
  if (edgeOpaqueRatio > 0.04) problems.push("subject touches or bleeds past the image edge");
  if (empty) problems.push("image is empty");
  else if (subjectCoverage < 0.04) problems.push("subject is too small in the frame");
  return {
    width,
    height,
    hasAlpha: transparentRatio > 0,
    transparentRatio: num(transparentRatio),
    edgeOpaqueRatio: num(edgeOpaqueRatio),
    subjectCoverage: num(subjectCoverage),
    bbox,
    pass: problems.length === 0,
    problems
  };
}
function fitSprite(raster, size, padding = 0.06) {
  const checks = checkSprite(raster);
  const box = checks.bbox.w > 0 ? checks.bbox : { x: 0, y: 0, w: raster.width, h: raster.height };
  const inner = Math.max(1, Math.round(size * (1 - padding * 2)));
  const scale = Math.min(inner / box.w, inner / box.h);
  const outW = Math.max(1, Math.round(box.w * scale));
  const outH = Math.max(1, Math.round(box.h * scale));
  const scaled = resample(raster, box, outW, outH);
  const out = new Uint8Array(size * size * 4);
  const offX = Math.floor((size - outW) / 2);
  const offY = Math.floor((size - outH) / 2);
  for (let y = 0; y < outH; y++) {
    out.set(scaled.subarray(y * outW * 4, (y + 1) * outW * 4), ((y + offY) * size + offX) * 4);
  }
  return { width: size, height: size, data: out };
}
function shrinkToWidth(raster, maxWidth) {
  if (raster.width <= maxWidth) return raster;
  const height = Math.max(1, Math.round(raster.height * maxWidth / raster.width));
  return { width: maxWidth, height, data: resample(raster, { x: 0, y: 0, w: raster.width, h: raster.height }, maxWidth, height) };
}
function resample(src, box, outW, outH) {
  const out = new Uint8Array(outW * outH * 4);
  const sx = box.w / outW;
  const sy = box.h / outH;
  for (let oy = 0; oy < outH; oy++) {
    const y0 = box.y + oy * sy;
    const y1 = y0 + sy;
    for (let ox = 0; ox < outW; ox++) {
      const x0 = box.x + ox * sx;
      const x1 = x0 + sx;
      let r = 0, g = 0, b = 0, a = 0, weight = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        if (wy <= 0 || y >= src.height) continue;
        for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
          const wx = Math.min(x + 1, x1) - Math.max(x, x0);
          if (wx <= 0 || x >= src.width) continue;
          const w = wx * wy;
          const i = (y * src.width + x) * 4;
          const alpha = src.data[i + 3] / 255;
          r += src.data[i] * alpha * w;
          g += src.data[i + 1] * alpha * w;
          b += src.data[i + 2] * alpha * w;
          a += alpha * w;
          weight += w;
        }
      }
      const o = (oy * outW + ox) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = weight > 0 ? Math.round(a / weight * 255) : 0;
    }
  }
  return out;
}
function jpegSize(buffer) {
  if (buffer[0] !== 255 || buffer[1] !== 216) return void 0;
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 255) {
      i++;
      continue;
    }
    const marker = buffer[i + 1];
    const length = buffer[i + 2] << 8 | buffer[i + 3];
    if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
      return { height: buffer[i + 5] << 8 | buffer[i + 6], width: buffer[i + 7] << 8 | buffer[i + 8] };
    }
    i += 2 + length;
  }
  return void 0;
}

// src/pricing.ts
var OPENAI_PRICES = {
  "gpt-image-2.5-flare": { textIn: 5, imageIn: 8, imageOut: 30 },
  "gpt-image-2.5-sunburst": { textIn: 5, imageIn: 8, imageOut: 30 },
  "gpt-image-2": { textIn: 5, imageIn: 8, imageOut: 30 }
};
var OUTPUT_TOKENS = {
  low: { square: 196, wide: 158 },
  medium: { square: 439, wide: 354 }
};
var PROMPT_TOKENS = 240;
var REFERENCE_TOKENS = 940;
function openaiCost(model, usage) {
  const price = OPENAI_PRICES[model];
  if (price === void 0 || usage === null) return null;
  return (usage.inputTokens * price.textIn + usage.outputTokens * price.imageOut) / 1e6;
}
function estimateOpenaiCost(model, quality, wide, count, withReference = false) {
  const price = OPENAI_PRICES[model];
  const tokens = OUTPUT_TOKENS[quality];
  if (price === void 0 || tokens === void 0) return null;
  const perImage = (PROMPT_TOKENS * price.textIn + (withReference ? REFERENCE_TOKENS * price.imageIn : 0) + (wide ? tokens.wide : tokens.square) * price.imageOut) / 1e6;
  return perImage * count;
}
function formatUsd(value) {
  return value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;
}

// src/share.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile as readFile6 } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { join as join6 } from "node:path";

// node_modules/qrcode-generator/dist/qrcode.mjs
var qrcode = function(typeNumber, errorCorrectionLevel) {
  const PAD0 = 236;
  const PAD1 = 17;
  let _typeNumber = typeNumber;
  const _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
  let _modules = null;
  let _moduleCount = 0;
  let _dataCache = null;
  const _dataList = [];
  const _this = {};
  const makeImpl = function(test, maskPattern) {
    _moduleCount = _typeNumber * 4 + 17;
    _modules = (function(moduleCount) {
      const modules = new Array(moduleCount);
      for (let row = 0; row < moduleCount; row += 1) {
        modules[row] = new Array(moduleCount);
        for (let col = 0; col < moduleCount; col += 1) {
          modules[row][col] = null;
        }
      }
      return modules;
    })(_moduleCount);
    setupPositionProbePattern(0, 0);
    setupPositionProbePattern(_moduleCount - 7, 0);
    setupPositionProbePattern(0, _moduleCount - 7);
    setupPositionAdjustPattern();
    setupTimingPattern();
    setupTypeInfo(test, maskPattern);
    if (_typeNumber >= 7) {
      setupTypeNumber(test);
    }
    if (_dataCache == null) {
      _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
    }
    mapData(_dataCache, maskPattern);
  };
  const setupPositionProbePattern = function(row, col) {
    for (let r = -1; r <= 7; r += 1) {
      if (row + r <= -1 || _moduleCount <= row + r) continue;
      for (let c = -1; c <= 7; c += 1) {
        if (col + c <= -1 || _moduleCount <= col + c) continue;
        if (0 <= r && r <= 6 && (c == 0 || c == 6) || 0 <= c && c <= 6 && (r == 0 || r == 6) || 2 <= r && r <= 4 && 2 <= c && c <= 4) {
          _modules[row + r][col + c] = true;
        } else {
          _modules[row + r][col + c] = false;
        }
      }
    }
  };
  const getBestMaskPattern = function() {
    let minLostPoint = 0;
    let pattern = 0;
    for (let i = 0; i < 8; i += 1) {
      makeImpl(true, i);
      const lostPoint = QRUtil.getLostPoint(_this);
      if (i == 0 || minLostPoint > lostPoint) {
        minLostPoint = lostPoint;
        pattern = i;
      }
    }
    return pattern;
  };
  const setupTimingPattern = function() {
    for (let r = 8; r < _moduleCount - 8; r += 1) {
      if (_modules[r][6] != null) {
        continue;
      }
      _modules[r][6] = r % 2 == 0;
    }
    for (let c = 8; c < _moduleCount - 8; c += 1) {
      if (_modules[6][c] != null) {
        continue;
      }
      _modules[6][c] = c % 2 == 0;
    }
  };
  const setupPositionAdjustPattern = function() {
    const pos = QRUtil.getPatternPosition(_typeNumber);
    for (let i = 0; i < pos.length; i += 1) {
      for (let j = 0; j < pos.length; j += 1) {
        const row = pos[i];
        const col = pos[j];
        if (_modules[row][col] != null) {
          continue;
        }
        for (let r = -2; r <= 2; r += 1) {
          for (let c = -2; c <= 2; c += 1) {
            if (r == -2 || r == 2 || c == -2 || c == 2 || r == 0 && c == 0) {
              _modules[row + r][col + c] = true;
            } else {
              _modules[row + r][col + c] = false;
            }
          }
        }
      }
    }
  };
  const setupTypeNumber = function(test) {
    const bits = QRUtil.getBCHTypeNumber(_typeNumber);
    for (let i = 0; i < 18; i += 1) {
      const mod = !test && (bits >> i & 1) == 1;
      _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
    }
    for (let i = 0; i < 18; i += 1) {
      const mod = !test && (bits >> i & 1) == 1;
      _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
    }
  };
  const setupTypeInfo = function(test, maskPattern) {
    const data = _errorCorrectionLevel << 3 | maskPattern;
    const bits = QRUtil.getBCHTypeInfo(data);
    for (let i = 0; i < 15; i += 1) {
      const mod = !test && (bits >> i & 1) == 1;
      if (i < 6) {
        _modules[i][8] = mod;
      } else if (i < 8) {
        _modules[i + 1][8] = mod;
      } else {
        _modules[_moduleCount - 15 + i][8] = mod;
      }
    }
    for (let i = 0; i < 15; i += 1) {
      const mod = !test && (bits >> i & 1) == 1;
      if (i < 8) {
        _modules[8][_moduleCount - i - 1] = mod;
      } else if (i < 9) {
        _modules[8][15 - i - 1 + 1] = mod;
      } else {
        _modules[8][15 - i - 1] = mod;
      }
    }
    _modules[_moduleCount - 8][8] = !test;
  };
  const mapData = function(data, maskPattern) {
    let inc = -1;
    let row = _moduleCount - 1;
    let bitIndex = 7;
    let byteIndex = 0;
    const maskFunc = QRUtil.getMaskFunction(maskPattern);
    for (let col = _moduleCount - 1; col > 0; col -= 2) {
      if (col == 6) col -= 1;
      while (true) {
        for (let c = 0; c < 2; c += 1) {
          if (_modules[row][col - c] == null) {
            let dark = false;
            if (byteIndex < data.length) {
              dark = (data[byteIndex] >>> bitIndex & 1) == 1;
            }
            const mask = maskFunc(row, col - c);
            if (mask) {
              dark = !dark;
            }
            _modules[row][col - c] = dark;
            bitIndex -= 1;
            if (bitIndex == -1) {
              byteIndex += 1;
              bitIndex = 7;
            }
          }
        }
        row += inc;
        if (row < 0 || _moduleCount <= row) {
          row -= inc;
          inc = -inc;
          break;
        }
      }
    }
  };
  const createBytes = function(buffer, rsBlocks) {
    let offset = 0;
    let maxDcCount = 0;
    let maxEcCount = 0;
    const dcdata = new Array(rsBlocks.length);
    const ecdata = new Array(rsBlocks.length);
    for (let r = 0; r < rsBlocks.length; r += 1) {
      const dcCount = rsBlocks[r].dataCount;
      const ecCount = rsBlocks[r].totalCount - dcCount;
      maxDcCount = Math.max(maxDcCount, dcCount);
      maxEcCount = Math.max(maxEcCount, ecCount);
      dcdata[r] = new Array(dcCount);
      for (let i = 0; i < dcdata[r].length; i += 1) {
        dcdata[r][i] = 255 & buffer.getBuffer()[i + offset];
      }
      offset += dcCount;
      const rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
      const rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);
      const modPoly = rawPoly.mod(rsPoly);
      ecdata[r] = new Array(rsPoly.getLength() - 1);
      for (let i = 0; i < ecdata[r].length; i += 1) {
        const modIndex = i + modPoly.getLength() - ecdata[r].length;
        ecdata[r][i] = modIndex >= 0 ? modPoly.getAt(modIndex) : 0;
      }
    }
    let totalCodeCount = 0;
    for (let i = 0; i < rsBlocks.length; i += 1) {
      totalCodeCount += rsBlocks[i].totalCount;
    }
    const data = new Array(totalCodeCount);
    let index = 0;
    for (let i = 0; i < maxDcCount; i += 1) {
      for (let r = 0; r < rsBlocks.length; r += 1) {
        if (i < dcdata[r].length) {
          data[index] = dcdata[r][i];
          index += 1;
        }
      }
    }
    for (let i = 0; i < maxEcCount; i += 1) {
      for (let r = 0; r < rsBlocks.length; r += 1) {
        if (i < ecdata[r].length) {
          data[index] = ecdata[r][i];
          index += 1;
        }
      }
    }
    return data;
  };
  const createData = function(typeNumber2, errorCorrectionLevel2, dataList) {
    const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, errorCorrectionLevel2);
    const buffer = qrBitBuffer();
    for (let i = 0; i < dataList.length; i += 1) {
      const data = dataList[i];
      buffer.put(data.getMode(), 4);
      buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
      data.write(buffer);
    }
    let totalDataCount = 0;
    for (let i = 0; i < rsBlocks.length; i += 1) {
      totalDataCount += rsBlocks[i].dataCount;
    }
    if (buffer.getLengthInBits() > totalDataCount * 8) {
      throw "code length overflow. (" + buffer.getLengthInBits() + ">" + totalDataCount * 8 + ")";
    }
    if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
      buffer.put(0, 4);
    }
    while (buffer.getLengthInBits() % 8 != 0) {
      buffer.putBit(false);
    }
    while (true) {
      if (buffer.getLengthInBits() >= totalDataCount * 8) {
        break;
      }
      buffer.put(PAD0, 8);
      if (buffer.getLengthInBits() >= totalDataCount * 8) {
        break;
      }
      buffer.put(PAD1, 8);
    }
    return createBytes(buffer, rsBlocks);
  };
  _this.addData = function(data, mode) {
    mode = mode || "Byte";
    let newData = null;
    switch (mode) {
      case "Numeric":
        newData = qrNumber(data);
        break;
      case "Alphanumeric":
        newData = qrAlphaNum(data);
        break;
      case "Byte":
        newData = qr8BitByte(data);
        break;
      case "Kanji":
        newData = qrKanji(data);
        break;
      default:
        throw "mode:" + mode;
    }
    _dataList.push(newData);
    _dataCache = null;
  };
  _this.isDark = function(row, col) {
    if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
      throw row + "," + col;
    }
    return _modules[row][col];
  };
  _this.getModuleCount = function() {
    return _moduleCount;
  };
  _this.make = function() {
    if (_typeNumber < 1) {
      let typeNumber2 = 1;
      for (; typeNumber2 < 40; typeNumber2++) {
        const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, _errorCorrectionLevel);
        const buffer = qrBitBuffer();
        for (let i = 0; i < _dataList.length; i++) {
          const data = _dataList[i];
          buffer.put(data.getMode(), 4);
          buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
          data.write(buffer);
        }
        let totalDataCount = 0;
        for (let i = 0; i < rsBlocks.length; i++) {
          totalDataCount += rsBlocks[i].dataCount;
        }
        if (buffer.getLengthInBits() <= totalDataCount * 8) {
          break;
        }
      }
      _typeNumber = typeNumber2;
    }
    makeImpl(false, getBestMaskPattern());
  };
  _this.createTableTag = function(cellSize, margin) {
    cellSize = cellSize || 2;
    margin = typeof margin == "undefined" ? cellSize * 4 : margin;
    let qrHtml = "";
    qrHtml += '<table style="';
    qrHtml += " border-width: 0px; border-style: none;";
    qrHtml += " border-collapse: collapse;";
    qrHtml += " padding: 0px; margin: " + margin + "px;";
    qrHtml += '">';
    qrHtml += "<tbody>";
    for (let r = 0; r < _this.getModuleCount(); r += 1) {
      qrHtml += "<tr>";
      for (let c = 0; c < _this.getModuleCount(); c += 1) {
        qrHtml += '<td style="';
        qrHtml += " border-width: 0px; border-style: none;";
        qrHtml += " border-collapse: collapse;";
        qrHtml += " padding: 0px; margin: 0px;";
        qrHtml += " width: " + cellSize + "px;";
        qrHtml += " height: " + cellSize + "px;";
        qrHtml += " background-color: ";
        qrHtml += _this.isDark(r, c) ? "#000000" : "#ffffff";
        qrHtml += ";";
        qrHtml += '"/>';
      }
      qrHtml += "</tr>";
    }
    qrHtml += "</tbody>";
    qrHtml += "</table>";
    return qrHtml;
  };
  _this.createSvgTag = function(cellSize, margin, alt, title) {
    let opts = {};
    if (typeof arguments[0] == "object") {
      opts = arguments[0];
      cellSize = opts.cellSize;
      margin = opts.margin;
      alt = opts.alt;
      title = opts.title;
    }
    cellSize = cellSize || 2;
    margin = typeof margin == "undefined" ? cellSize * 4 : margin;
    alt = typeof alt === "string" ? { text: alt } : alt || {};
    alt.text = alt.text || null;
    alt.id = alt.text ? alt.id || "qrcode-description" : null;
    title = typeof title === "string" ? { text: title } : title || {};
    title.text = title.text || null;
    title.id = title.text ? title.id || "qrcode-title" : null;
    const size = _this.getModuleCount() * cellSize + margin * 2;
    let c, mc, r, mr, qrSvg2 = "", rect;
    rect = "l" + cellSize + ",0 0," + cellSize + " -" + cellSize + ",0 0,-" + cellSize + "z ";
    qrSvg2 += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
    qrSvg2 += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : "";
    qrSvg2 += ' viewBox="0 0 ' + size + " " + size + '" ';
    qrSvg2 += ' preserveAspectRatio="xMinYMin meet"';
    qrSvg2 += title.text || alt.text ? ' role="img" aria-labelledby="' + escapeXml2([title.id, alt.id].join(" ").trim()) + '"' : "";
    qrSvg2 += ">";
    qrSvg2 += title.text ? '<title id="' + escapeXml2(title.id) + '">' + escapeXml2(title.text) + "</title>" : "";
    qrSvg2 += alt.text ? '<description id="' + escapeXml2(alt.id) + '">' + escapeXml2(alt.text) + "</description>" : "";
    qrSvg2 += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
    qrSvg2 += '<path d="';
    for (r = 0; r < _this.getModuleCount(); r += 1) {
      mr = r * cellSize + margin;
      for (c = 0; c < _this.getModuleCount(); c += 1) {
        if (_this.isDark(r, c)) {
          mc = c * cellSize + margin;
          qrSvg2 += "M" + mc + "," + mr + rect;
        }
      }
    }
    qrSvg2 += '" stroke="transparent" fill="black"/>';
    qrSvg2 += "</svg>";
    return qrSvg2;
  };
  _this.createDataURL = function(cellSize, margin) {
    cellSize = cellSize || 2;
    margin = typeof margin == "undefined" ? cellSize * 4 : margin;
    const size = _this.getModuleCount() * cellSize + margin * 2;
    const min = margin;
    const max = size - margin;
    return createDataURL(size, size, function(x, y) {
      if (min <= x && x < max && min <= y && y < max) {
        const c = Math.floor((x - min) / cellSize);
        const r = Math.floor((y - min) / cellSize);
        return _this.isDark(r, c) ? 0 : 1;
      } else {
        return 1;
      }
    });
  };
  _this.createImgTag = function(cellSize, margin, alt) {
    cellSize = cellSize || 2;
    margin = typeof margin == "undefined" ? cellSize * 4 : margin;
    const size = _this.getModuleCount() * cellSize + margin * 2;
    let img = "";
    img += "<img";
    img += ' src="';
    img += _this.createDataURL(cellSize, margin);
    img += '"';
    img += ' width="';
    img += size;
    img += '"';
    img += ' height="';
    img += size;
    img += '"';
    if (alt) {
      img += ' alt="';
      img += escapeXml2(alt);
      img += '"';
    }
    img += "/>";
    return img;
  };
  const escapeXml2 = function(s) {
    let escaped = "";
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charAt(i);
      switch (c) {
        case "<":
          escaped += "&lt;";
          break;
        case ">":
          escaped += "&gt;";
          break;
        case "&":
          escaped += "&amp;";
          break;
        case '"':
          escaped += "&quot;";
          break;
        default:
          escaped += c;
          break;
      }
    }
    return escaped;
  };
  const _createHalfASCII = function(margin) {
    const cellSize = 1;
    margin = typeof margin == "undefined" ? cellSize * 2 : margin;
    const size = _this.getModuleCount() * cellSize + margin * 2;
    const min = margin;
    const max = size - margin;
    let y, x, r1, r2, p;
    const blocks = {
      "\u2588\u2588": "\u2588",
      "\u2588 ": "\u2580",
      " \u2588": "\u2584",
      "  ": " "
    };
    const blocksLastLineNoMargin = {
      "\u2588\u2588": "\u2580",
      "\u2588 ": "\u2580",
      " \u2588": " ",
      "  ": " "
    };
    let ascii = "";
    for (y = 0; y < size; y += 2) {
      r1 = Math.floor((y - min) / cellSize);
      r2 = Math.floor((y + 1 - min) / cellSize);
      for (x = 0; x < size; x += 1) {
        p = "\u2588";
        if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
          p = " ";
        }
        if (min <= x && x < max && min <= y + 1 && y + 1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
          p += " ";
        } else {
          p += "\u2588";
        }
        ascii += margin < 1 && y + 1 >= max ? blocksLastLineNoMargin[p] : blocks[p];
      }
      ascii += "\n";
    }
    if (size % 2 && margin > 0) {
      return ascii.substring(0, ascii.length - size - 1) + Array(size + 1).join("\u2580");
    }
    return ascii.substring(0, ascii.length - 1);
  };
  _this.createASCII = function(cellSize, margin) {
    cellSize = cellSize || 1;
    if (cellSize < 2) {
      return _createHalfASCII(margin);
    }
    cellSize -= 1;
    margin = typeof margin == "undefined" ? cellSize * 2 : margin;
    const size = _this.getModuleCount() * cellSize + margin * 2;
    const min = margin;
    const max = size - margin;
    let y, x, r, p;
    const white = Array(cellSize + 1).join("\u2588\u2588");
    const black = Array(cellSize + 1).join("  ");
    let ascii = "";
    let line = "";
    for (y = 0; y < size; y += 1) {
      r = Math.floor((y - min) / cellSize);
      line = "";
      for (x = 0; x < size; x += 1) {
        p = 1;
        if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
          p = 0;
        }
        line += p ? white : black;
      }
      for (r = 0; r < cellSize; r += 1) {
        ascii += line + "\n";
      }
    }
    return ascii.substring(0, ascii.length - 1);
  };
  _this.renderTo2dContext = function(context, cellSize) {
    cellSize = cellSize || 2;
    const length = _this.getModuleCount();
    for (let row = 0; row < length; row++) {
      for (let col = 0; col < length; col++) {
        context.fillStyle = _this.isDark(row, col) ? "black" : "white";
        context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
      }
    }
  };
  return _this;
};
qrcode.stringToBytes = function(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    bytes.push(c & 255);
  }
  return bytes;
};
qrcode.createStringToBytes = function(unicodeData, numChars) {
  const unicodeMap = (function() {
    const bin = base64DecodeInputStream(unicodeData);
    const read = function() {
      const b = bin.read();
      if (b == -1) throw "eof";
      return b;
    };
    let count = 0;
    const unicodeMap2 = {};
    while (true) {
      const b0 = bin.read();
      if (b0 == -1) break;
      const b1 = read();
      const b2 = read();
      const b3 = read();
      const k = String.fromCharCode(b0 << 8 | b1);
      const v = b2 << 8 | b3;
      unicodeMap2[k] = v;
      count += 1;
    }
    if (count != numChars) {
      throw count + " != " + numChars;
    }
    return unicodeMap2;
  })();
  const unknownChar = "?".charCodeAt(0);
  return function(s) {
    const bytes = [];
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (c < 128) {
        bytes.push(c);
      } else {
        const b = unicodeMap[s.charAt(i)];
        if (typeof b == "number") {
          if ((b & 255) == b) {
            bytes.push(b);
          } else {
            bytes.push(b >>> 8);
            bytes.push(b & 255);
          }
        } else {
          bytes.push(unknownChar);
        }
      }
    }
    return bytes;
  };
};
var QRMode = {
  MODE_NUMBER: 1 << 0,
  MODE_ALPHA_NUM: 1 << 1,
  MODE_8BIT_BYTE: 1 << 2,
  MODE_KANJI: 1 << 3
};
var QRErrorCorrectionLevel = {
  L: 1,
  M: 0,
  Q: 3,
  H: 2
};
var QRMaskPattern = {
  PATTERN000: 0,
  PATTERN001: 1,
  PATTERN010: 2,
  PATTERN011: 3,
  PATTERN100: 4,
  PATTERN101: 5,
  PATTERN110: 6,
  PATTERN111: 7
};
var QRUtil = (function() {
  const PATTERN_POSITION_TABLE = [
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
    [6, 28, 50, 72, 94],
    [6, 26, 50, 74, 98],
    [6, 30, 54, 78, 102],
    [6, 28, 54, 80, 106],
    [6, 32, 58, 84, 110],
    [6, 30, 58, 86, 114],
    [6, 34, 62, 90, 118],
    [6, 26, 50, 74, 98, 122],
    [6, 30, 54, 78, 102, 126],
    [6, 26, 52, 78, 104, 130],
    [6, 30, 56, 82, 108, 134],
    [6, 34, 60, 86, 112, 138],
    [6, 30, 58, 86, 114, 142],
    [6, 34, 62, 90, 118, 146],
    [6, 30, 54, 78, 102, 126, 150],
    [6, 24, 50, 76, 102, 128, 154],
    [6, 28, 54, 80, 106, 132, 158],
    [6, 32, 58, 84, 110, 136, 162],
    [6, 26, 54, 82, 110, 138, 166],
    [6, 30, 58, 86, 114, 142, 170]
  ];
  const G15 = 1 << 10 | 1 << 8 | 1 << 5 | 1 << 4 | 1 << 2 | 1 << 1 | 1 << 0;
  const G18 = 1 << 12 | 1 << 11 | 1 << 10 | 1 << 9 | 1 << 8 | 1 << 5 | 1 << 2 | 1 << 0;
  const G15_MASK = 1 << 14 | 1 << 12 | 1 << 10 | 1 << 4 | 1 << 1;
  const _this = {};
  const getBCHDigit = function(data) {
    let digit = 0;
    while (data != 0) {
      digit += 1;
      data >>>= 1;
    }
    return digit;
  };
  _this.getBCHTypeInfo = function(data) {
    let d = data << 10;
    while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
      d ^= G15 << getBCHDigit(d) - getBCHDigit(G15);
    }
    return (data << 10 | d) ^ G15_MASK;
  };
  _this.getBCHTypeNumber = function(data) {
    let d = data << 12;
    while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
      d ^= G18 << getBCHDigit(d) - getBCHDigit(G18);
    }
    return data << 12 | d;
  };
  _this.getPatternPosition = function(typeNumber) {
    return PATTERN_POSITION_TABLE[typeNumber - 1];
  };
  _this.getMaskFunction = function(maskPattern) {
    switch (maskPattern) {
      case QRMaskPattern.PATTERN000:
        return function(i, j) {
          return (i + j) % 2 == 0;
        };
      case QRMaskPattern.PATTERN001:
        return function(i, j) {
          return i % 2 == 0;
        };
      case QRMaskPattern.PATTERN010:
        return function(i, j) {
          return j % 3 == 0;
        };
      case QRMaskPattern.PATTERN011:
        return function(i, j) {
          return (i + j) % 3 == 0;
        };
      case QRMaskPattern.PATTERN100:
        return function(i, j) {
          return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 == 0;
        };
      case QRMaskPattern.PATTERN101:
        return function(i, j) {
          return i * j % 2 + i * j % 3 == 0;
        };
      case QRMaskPattern.PATTERN110:
        return function(i, j) {
          return (i * j % 2 + i * j % 3) % 2 == 0;
        };
      case QRMaskPattern.PATTERN111:
        return function(i, j) {
          return (i * j % 3 + (i + j) % 2) % 2 == 0;
        };
      default:
        throw "bad maskPattern:" + maskPattern;
    }
  };
  _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
    let a = qrPolynomial([1], 0);
    for (let i = 0; i < errorCorrectLength; i += 1) {
      a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0));
    }
    return a;
  };
  _this.getLengthInBits = function(mode, type) {
    if (1 <= type && type < 10) {
      switch (mode) {
        case QRMode.MODE_NUMBER:
          return 10;
        case QRMode.MODE_ALPHA_NUM:
          return 9;
        case QRMode.MODE_8BIT_BYTE:
          return 8;
        case QRMode.MODE_KANJI:
          return 8;
        default:
          throw "mode:" + mode;
      }
    } else if (type < 27) {
      switch (mode) {
        case QRMode.MODE_NUMBER:
          return 12;
        case QRMode.MODE_ALPHA_NUM:
          return 11;
        case QRMode.MODE_8BIT_BYTE:
          return 16;
        case QRMode.MODE_KANJI:
          return 10;
        default:
          throw "mode:" + mode;
      }
    } else if (type < 41) {
      switch (mode) {
        case QRMode.MODE_NUMBER:
          return 14;
        case QRMode.MODE_ALPHA_NUM:
          return 13;
        case QRMode.MODE_8BIT_BYTE:
          return 16;
        case QRMode.MODE_KANJI:
          return 12;
        default:
          throw "mode:" + mode;
      }
    } else {
      throw "type:" + type;
    }
  };
  _this.getLostPoint = function(qrcode2) {
    const moduleCount = qrcode2.getModuleCount();
    let lostPoint = 0;
    for (let row = 0; row < moduleCount; row += 1) {
      for (let col = 0; col < moduleCount; col += 1) {
        let sameCount = 0;
        const dark = qrcode2.isDark(row, col);
        for (let r = -1; r <= 1; r += 1) {
          if (row + r < 0 || moduleCount <= row + r) {
            continue;
          }
          for (let c = -1; c <= 1; c += 1) {
            if (col + c < 0 || moduleCount <= col + c) {
              continue;
            }
            if (r == 0 && c == 0) {
              continue;
            }
            if (dark == qrcode2.isDark(row + r, col + c)) {
              sameCount += 1;
            }
          }
        }
        if (sameCount > 5) {
          lostPoint += 3 + sameCount - 5;
        }
      }
    }
    ;
    for (let row = 0; row < moduleCount - 1; row += 1) {
      for (let col = 0; col < moduleCount - 1; col += 1) {
        let count = 0;
        if (qrcode2.isDark(row, col)) count += 1;
        if (qrcode2.isDark(row + 1, col)) count += 1;
        if (qrcode2.isDark(row, col + 1)) count += 1;
        if (qrcode2.isDark(row + 1, col + 1)) count += 1;
        if (count == 0 || count == 4) {
          lostPoint += 3;
        }
      }
    }
    for (let row = 0; row < moduleCount; row += 1) {
      for (let col = 0; col < moduleCount - 6; col += 1) {
        if (qrcode2.isDark(row, col) && !qrcode2.isDark(row, col + 1) && qrcode2.isDark(row, col + 2) && qrcode2.isDark(row, col + 3) && qrcode2.isDark(row, col + 4) && !qrcode2.isDark(row, col + 5) && qrcode2.isDark(row, col + 6)) {
          lostPoint += 40;
        }
      }
    }
    for (let col = 0; col < moduleCount; col += 1) {
      for (let row = 0; row < moduleCount - 6; row += 1) {
        if (qrcode2.isDark(row, col) && !qrcode2.isDark(row + 1, col) && qrcode2.isDark(row + 2, col) && qrcode2.isDark(row + 3, col) && qrcode2.isDark(row + 4, col) && !qrcode2.isDark(row + 5, col) && qrcode2.isDark(row + 6, col)) {
          lostPoint += 40;
        }
      }
    }
    let darkCount = 0;
    for (let col = 0; col < moduleCount; col += 1) {
      for (let row = 0; row < moduleCount; row += 1) {
        if (qrcode2.isDark(row, col)) {
          darkCount += 1;
        }
      }
    }
    const ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
    lostPoint += ratio * 10;
    return lostPoint;
  };
  return _this;
})();
var QRMath = (function() {
  const EXP_TABLE = new Array(256);
  const LOG_TABLE = new Array(256);
  for (let i = 0; i < 8; i += 1) {
    EXP_TABLE[i] = 1 << i;
  }
  for (let i = 8; i < 256; i += 1) {
    EXP_TABLE[i] = EXP_TABLE[i - 4] ^ EXP_TABLE[i - 5] ^ EXP_TABLE[i - 6] ^ EXP_TABLE[i - 8];
  }
  for (let i = 0; i < 255; i += 1) {
    LOG_TABLE[EXP_TABLE[i]] = i;
  }
  const _this = {};
  _this.glog = function(n) {
    if (n < 1) {
      throw "glog(" + n + ")";
    }
    return LOG_TABLE[n];
  };
  _this.gexp = function(n) {
    while (n < 0) {
      n += 255;
    }
    while (n >= 256) {
      n -= 255;
    }
    return EXP_TABLE[n];
  };
  return _this;
})();
var qrPolynomial = function(num2, shift) {
  if (typeof num2.length == "undefined") {
    throw num2.length + "/" + shift;
  }
  const _num = (function() {
    let offset = 0;
    while (offset < num2.length && num2[offset] == 0) {
      offset += 1;
    }
    const _num2 = new Array(num2.length - offset + shift);
    for (let i = 0; i < num2.length - offset; i += 1) {
      _num2[i] = num2[i + offset];
    }
    return _num2;
  })();
  const _this = {};
  _this.getAt = function(index) {
    return _num[index];
  };
  _this.getLength = function() {
    return _num.length;
  };
  _this.multiply = function(e) {
    const num3 = new Array(_this.getLength() + e.getLength() - 1);
    for (let i = 0; i < _this.getLength(); i += 1) {
      for (let j = 0; j < e.getLength(); j += 1) {
        num3[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i)) + QRMath.glog(e.getAt(j)));
      }
    }
    return qrPolynomial(num3, 0);
  };
  _this.mod = function(e) {
    if (_this.getLength() - e.getLength() < 0) {
      return _this;
    }
    const ratio = QRMath.glog(_this.getAt(0)) - QRMath.glog(e.getAt(0));
    const num3 = new Array(_this.getLength());
    for (let i = 0; i < _this.getLength(); i += 1) {
      num3[i] = _this.getAt(i);
    }
    for (let i = 0; i < e.getLength(); i += 1) {
      num3[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i)) + ratio);
    }
    return qrPolynomial(num3, 0).mod(e);
  };
  return _this;
};
var QRRSBlock = (function() {
  const RS_BLOCK_TABLE = [
    // L
    // M
    // Q
    // H
    // 1
    [1, 26, 19],
    [1, 26, 16],
    [1, 26, 13],
    [1, 26, 9],
    // 2
    [1, 44, 34],
    [1, 44, 28],
    [1, 44, 22],
    [1, 44, 16],
    // 3
    [1, 70, 55],
    [1, 70, 44],
    [2, 35, 17],
    [2, 35, 13],
    // 4
    [1, 100, 80],
    [2, 50, 32],
    [2, 50, 24],
    [4, 25, 9],
    // 5
    [1, 134, 108],
    [2, 67, 43],
    [2, 33, 15, 2, 34, 16],
    [2, 33, 11, 2, 34, 12],
    // 6
    [2, 86, 68],
    [4, 43, 27],
    [4, 43, 19],
    [4, 43, 15],
    // 7
    [2, 98, 78],
    [4, 49, 31],
    [2, 32, 14, 4, 33, 15],
    [4, 39, 13, 1, 40, 14],
    // 8
    [2, 121, 97],
    [2, 60, 38, 2, 61, 39],
    [4, 40, 18, 2, 41, 19],
    [4, 40, 14, 2, 41, 15],
    // 9
    [2, 146, 116],
    [3, 58, 36, 2, 59, 37],
    [4, 36, 16, 4, 37, 17],
    [4, 36, 12, 4, 37, 13],
    // 10
    [2, 86, 68, 2, 87, 69],
    [4, 69, 43, 1, 70, 44],
    [6, 43, 19, 2, 44, 20],
    [6, 43, 15, 2, 44, 16],
    // 11
    [4, 101, 81],
    [1, 80, 50, 4, 81, 51],
    [4, 50, 22, 4, 51, 23],
    [3, 36, 12, 8, 37, 13],
    // 12
    [2, 116, 92, 2, 117, 93],
    [6, 58, 36, 2, 59, 37],
    [4, 46, 20, 6, 47, 21],
    [7, 42, 14, 4, 43, 15],
    // 13
    [4, 133, 107],
    [8, 59, 37, 1, 60, 38],
    [8, 44, 20, 4, 45, 21],
    [12, 33, 11, 4, 34, 12],
    // 14
    [3, 145, 115, 1, 146, 116],
    [4, 64, 40, 5, 65, 41],
    [11, 36, 16, 5, 37, 17],
    [11, 36, 12, 5, 37, 13],
    // 15
    [5, 109, 87, 1, 110, 88],
    [5, 65, 41, 5, 66, 42],
    [5, 54, 24, 7, 55, 25],
    [11, 36, 12, 7, 37, 13],
    // 16
    [5, 122, 98, 1, 123, 99],
    [7, 73, 45, 3, 74, 46],
    [15, 43, 19, 2, 44, 20],
    [3, 45, 15, 13, 46, 16],
    // 17
    [1, 135, 107, 5, 136, 108],
    [10, 74, 46, 1, 75, 47],
    [1, 50, 22, 15, 51, 23],
    [2, 42, 14, 17, 43, 15],
    // 18
    [5, 150, 120, 1, 151, 121],
    [9, 69, 43, 4, 70, 44],
    [17, 50, 22, 1, 51, 23],
    [2, 42, 14, 19, 43, 15],
    // 19
    [3, 141, 113, 4, 142, 114],
    [3, 70, 44, 11, 71, 45],
    [17, 47, 21, 4, 48, 22],
    [9, 39, 13, 16, 40, 14],
    // 20
    [3, 135, 107, 5, 136, 108],
    [3, 67, 41, 13, 68, 42],
    [15, 54, 24, 5, 55, 25],
    [15, 43, 15, 10, 44, 16],
    // 21
    [4, 144, 116, 4, 145, 117],
    [17, 68, 42],
    [17, 50, 22, 6, 51, 23],
    [19, 46, 16, 6, 47, 17],
    // 22
    [2, 139, 111, 7, 140, 112],
    [17, 74, 46],
    [7, 54, 24, 16, 55, 25],
    [34, 37, 13],
    // 23
    [4, 151, 121, 5, 152, 122],
    [4, 75, 47, 14, 76, 48],
    [11, 54, 24, 14, 55, 25],
    [16, 45, 15, 14, 46, 16],
    // 24
    [6, 147, 117, 4, 148, 118],
    [6, 73, 45, 14, 74, 46],
    [11, 54, 24, 16, 55, 25],
    [30, 46, 16, 2, 47, 17],
    // 25
    [8, 132, 106, 4, 133, 107],
    [8, 75, 47, 13, 76, 48],
    [7, 54, 24, 22, 55, 25],
    [22, 45, 15, 13, 46, 16],
    // 26
    [10, 142, 114, 2, 143, 115],
    [19, 74, 46, 4, 75, 47],
    [28, 50, 22, 6, 51, 23],
    [33, 46, 16, 4, 47, 17],
    // 27
    [8, 152, 122, 4, 153, 123],
    [22, 73, 45, 3, 74, 46],
    [8, 53, 23, 26, 54, 24],
    [12, 45, 15, 28, 46, 16],
    // 28
    [3, 147, 117, 10, 148, 118],
    [3, 73, 45, 23, 74, 46],
    [4, 54, 24, 31, 55, 25],
    [11, 45, 15, 31, 46, 16],
    // 29
    [7, 146, 116, 7, 147, 117],
    [21, 73, 45, 7, 74, 46],
    [1, 53, 23, 37, 54, 24],
    [19, 45, 15, 26, 46, 16],
    // 30
    [5, 145, 115, 10, 146, 116],
    [19, 75, 47, 10, 76, 48],
    [15, 54, 24, 25, 55, 25],
    [23, 45, 15, 25, 46, 16],
    // 31
    [13, 145, 115, 3, 146, 116],
    [2, 74, 46, 29, 75, 47],
    [42, 54, 24, 1, 55, 25],
    [23, 45, 15, 28, 46, 16],
    // 32
    [17, 145, 115],
    [10, 74, 46, 23, 75, 47],
    [10, 54, 24, 35, 55, 25],
    [19, 45, 15, 35, 46, 16],
    // 33
    [17, 145, 115, 1, 146, 116],
    [14, 74, 46, 21, 75, 47],
    [29, 54, 24, 19, 55, 25],
    [11, 45, 15, 46, 46, 16],
    // 34
    [13, 145, 115, 6, 146, 116],
    [14, 74, 46, 23, 75, 47],
    [44, 54, 24, 7, 55, 25],
    [59, 46, 16, 1, 47, 17],
    // 35
    [12, 151, 121, 7, 152, 122],
    [12, 75, 47, 26, 76, 48],
    [39, 54, 24, 14, 55, 25],
    [22, 45, 15, 41, 46, 16],
    // 36
    [6, 151, 121, 14, 152, 122],
    [6, 75, 47, 34, 76, 48],
    [46, 54, 24, 10, 55, 25],
    [2, 45, 15, 64, 46, 16],
    // 37
    [17, 152, 122, 4, 153, 123],
    [29, 74, 46, 14, 75, 47],
    [49, 54, 24, 10, 55, 25],
    [24, 45, 15, 46, 46, 16],
    // 38
    [4, 152, 122, 18, 153, 123],
    [13, 74, 46, 32, 75, 47],
    [48, 54, 24, 14, 55, 25],
    [42, 45, 15, 32, 46, 16],
    // 39
    [20, 147, 117, 4, 148, 118],
    [40, 75, 47, 7, 76, 48],
    [43, 54, 24, 22, 55, 25],
    [10, 45, 15, 67, 46, 16],
    // 40
    [19, 148, 118, 6, 149, 119],
    [18, 75, 47, 31, 76, 48],
    [34, 54, 24, 34, 55, 25],
    [20, 45, 15, 61, 46, 16]
  ];
  const qrRSBlock = function(totalCount, dataCount) {
    const _this2 = {};
    _this2.totalCount = totalCount;
    _this2.dataCount = dataCount;
    return _this2;
  };
  const _this = {};
  const getRsBlockTable = function(typeNumber, errorCorrectionLevel) {
    switch (errorCorrectionLevel) {
      case QRErrorCorrectionLevel.L:
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
      case QRErrorCorrectionLevel.M:
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
      case QRErrorCorrectionLevel.Q:
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
      case QRErrorCorrectionLevel.H:
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
      default:
        return void 0;
    }
  };
  _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {
    const rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);
    if (typeof rsBlock == "undefined") {
      throw "bad rs block @ typeNumber:" + typeNumber + "/errorCorrectionLevel:" + errorCorrectionLevel;
    }
    const length = rsBlock.length / 3;
    const list = [];
    for (let i = 0; i < length; i += 1) {
      const count = rsBlock[i * 3 + 0];
      const totalCount = rsBlock[i * 3 + 1];
      const dataCount = rsBlock[i * 3 + 2];
      for (let j = 0; j < count; j += 1) {
        list.push(qrRSBlock(totalCount, dataCount));
      }
    }
    return list;
  };
  return _this;
})();
var qrBitBuffer = function() {
  const _buffer = [];
  let _length = 0;
  const _this = {};
  _this.getBuffer = function() {
    return _buffer;
  };
  _this.getAt = function(index) {
    const bufIndex = Math.floor(index / 8);
    return (_buffer[bufIndex] >>> 7 - index % 8 & 1) == 1;
  };
  _this.put = function(num2, length) {
    for (let i = 0; i < length; i += 1) {
      _this.putBit((num2 >>> length - i - 1 & 1) == 1);
    }
  };
  _this.getLengthInBits = function() {
    return _length;
  };
  _this.putBit = function(bit) {
    const bufIndex = Math.floor(_length / 8);
    if (_buffer.length <= bufIndex) {
      _buffer.push(0);
    }
    if (bit) {
      _buffer[bufIndex] |= 128 >>> _length % 8;
    }
    _length += 1;
  };
  return _this;
};
var qrNumber = function(data) {
  const _mode = QRMode.MODE_NUMBER;
  const _data = data;
  const _this = {};
  _this.getMode = function() {
    return _mode;
  };
  _this.getLength = function(buffer) {
    return _data.length;
  };
  _this.write = function(buffer) {
    const data2 = _data;
    let i = 0;
    while (i + 2 < data2.length) {
      buffer.put(strToNum(data2.substring(i, i + 3)), 10);
      i += 3;
    }
    if (i < data2.length) {
      if (data2.length - i == 1) {
        buffer.put(strToNum(data2.substring(i, i + 1)), 4);
      } else if (data2.length - i == 2) {
        buffer.put(strToNum(data2.substring(i, i + 2)), 7);
      }
    }
  };
  const strToNum = function(s) {
    let num2 = 0;
    for (let i = 0; i < s.length; i += 1) {
      num2 = num2 * 10 + chatToNum(s.charAt(i));
    }
    return num2;
  };
  const chatToNum = function(c) {
    if ("0" <= c && c <= "9") {
      return c.charCodeAt(0) - "0".charCodeAt(0);
    }
    throw "illegal char :" + c;
  };
  return _this;
};
var qrAlphaNum = function(data) {
  const _mode = QRMode.MODE_ALPHA_NUM;
  const _data = data;
  const _this = {};
  _this.getMode = function() {
    return _mode;
  };
  _this.getLength = function(buffer) {
    return _data.length;
  };
  _this.write = function(buffer) {
    const s = _data;
    let i = 0;
    while (i + 1 < s.length) {
      buffer.put(
        getCode(s.charAt(i)) * 45 + getCode(s.charAt(i + 1)),
        11
      );
      i += 2;
    }
    if (i < s.length) {
      buffer.put(getCode(s.charAt(i)), 6);
    }
  };
  const getCode = function(c) {
    if ("0" <= c && c <= "9") {
      return c.charCodeAt(0) - "0".charCodeAt(0);
    } else if ("A" <= c && c <= "Z") {
      return c.charCodeAt(0) - "A".charCodeAt(0) + 10;
    } else {
      switch (c) {
        case " ":
          return 36;
        case "$":
          return 37;
        case "%":
          return 38;
        case "*":
          return 39;
        case "+":
          return 40;
        case "-":
          return 41;
        case ".":
          return 42;
        case "/":
          return 43;
        case ":":
          return 44;
        default:
          throw "illegal char :" + c;
      }
    }
  };
  return _this;
};
var qr8BitByte = function(data) {
  const _mode = QRMode.MODE_8BIT_BYTE;
  const _data = data;
  const _bytes = qrcode.stringToBytes(data);
  const _this = {};
  _this.getMode = function() {
    return _mode;
  };
  _this.getLength = function(buffer) {
    return _bytes.length;
  };
  _this.write = function(buffer) {
    for (let i = 0; i < _bytes.length; i += 1) {
      buffer.put(_bytes[i], 8);
    }
  };
  return _this;
};
var qrKanji = function(data) {
  const _mode = QRMode.MODE_KANJI;
  const _data = data;
  const stringToBytes2 = qrcode.stringToBytes;
  !(function(c, code) {
    const test = stringToBytes2(c);
    if (test.length != 2 || (test[0] << 8 | test[1]) != code) {
      throw "sjis not supported.";
    }
  })("\u53CB", 38726);
  const _bytes = stringToBytes2(data);
  const _this = {};
  _this.getMode = function() {
    return _mode;
  };
  _this.getLength = function(buffer) {
    return ~~(_bytes.length / 2);
  };
  _this.write = function(buffer) {
    const data2 = _bytes;
    let i = 0;
    while (i + 1 < data2.length) {
      let c = (255 & data2[i]) << 8 | 255 & data2[i + 1];
      if (33088 <= c && c <= 40956) {
        c -= 33088;
      } else if (57408 <= c && c <= 60351) {
        c -= 49472;
      } else {
        throw "illegal char at " + (i + 1) + "/" + c;
      }
      c = (c >>> 8 & 255) * 192 + (c & 255);
      buffer.put(c, 13);
      i += 2;
    }
    if (i < data2.length) {
      throw "illegal char at " + (i + 1);
    }
  };
  return _this;
};
var byteArrayOutputStream = function() {
  const _bytes = [];
  const _this = {};
  _this.writeByte = function(b) {
    _bytes.push(b & 255);
  };
  _this.writeShort = function(i) {
    _this.writeByte(i);
    _this.writeByte(i >>> 8);
  };
  _this.writeBytes = function(b, off, len) {
    off = off || 0;
    len = len || b.length;
    for (let i = 0; i < len; i += 1) {
      _this.writeByte(b[i + off]);
    }
  };
  _this.writeString = function(s) {
    for (let i = 0; i < s.length; i += 1) {
      _this.writeByte(s.charCodeAt(i));
    }
  };
  _this.toByteArray = function() {
    return _bytes;
  };
  _this.toString = function() {
    let s = "";
    s += "[";
    for (let i = 0; i < _bytes.length; i += 1) {
      if (i > 0) {
        s += ",";
      }
      s += _bytes[i];
    }
    s += "]";
    return s;
  };
  return _this;
};
var base64EncodeOutputStream = function() {
  let _buffer = 0;
  let _buflen = 0;
  let _length = 0;
  let _base64 = "";
  const _this = {};
  const writeEncoded = function(b) {
    _base64 += String.fromCharCode(encode(b & 63));
  };
  const encode = function(n) {
    if (n < 0) {
      throw "n:" + n;
    } else if (n < 26) {
      return 65 + n;
    } else if (n < 52) {
      return 97 + (n - 26);
    } else if (n < 62) {
      return 48 + (n - 52);
    } else if (n == 62) {
      return 43;
    } else if (n == 63) {
      return 47;
    } else {
      throw "n:" + n;
    }
  };
  _this.writeByte = function(n) {
    _buffer = _buffer << 8 | n & 255;
    _buflen += 8;
    _length += 1;
    while (_buflen >= 6) {
      writeEncoded(_buffer >>> _buflen - 6);
      _buflen -= 6;
    }
  };
  _this.flush = function() {
    if (_buflen > 0) {
      writeEncoded(_buffer << 6 - _buflen);
      _buffer = 0;
      _buflen = 0;
    }
    if (_length % 3 != 0) {
      const padlen = 3 - _length % 3;
      for (let i = 0; i < padlen; i += 1) {
        _base64 += "=";
      }
    }
  };
  _this.toString = function() {
    return _base64;
  };
  return _this;
};
var base64DecodeInputStream = function(str) {
  const _str = str;
  let _pos = 0;
  let _buffer = 0;
  let _buflen = 0;
  const _this = {};
  _this.read = function() {
    while (_buflen < 8) {
      if (_pos >= _str.length) {
        if (_buflen == 0) {
          return -1;
        }
        throw "unexpected end of file./" + _buflen;
      }
      const c = _str.charAt(_pos);
      _pos += 1;
      if (c == "=") {
        _buflen = 0;
        return -1;
      } else if (c.match(/^\s$/)) {
        continue;
      }
      _buffer = _buffer << 6 | decode(c.charCodeAt(0));
      _buflen += 6;
    }
    const n = _buffer >>> _buflen - 8 & 255;
    _buflen -= 8;
    return n;
  };
  const decode = function(c) {
    if (65 <= c && c <= 90) {
      return c - 65;
    } else if (97 <= c && c <= 122) {
      return c - 97 + 26;
    } else if (48 <= c && c <= 57) {
      return c - 48 + 52;
    } else if (c == 43) {
      return 62;
    } else if (c == 47) {
      return 63;
    } else {
      throw "c:" + c;
    }
  };
  return _this;
};
var gifImage = function(width, height) {
  const _width = width;
  const _height = height;
  const _data = new Array(width * height);
  const _this = {};
  _this.setPixel = function(x, y, pixel) {
    _data[y * _width + x] = pixel;
  };
  _this.write = function(out) {
    out.writeString("GIF87a");
    out.writeShort(_width);
    out.writeShort(_height);
    out.writeByte(128);
    out.writeByte(0);
    out.writeByte(0);
    out.writeByte(0);
    out.writeByte(0);
    out.writeByte(0);
    out.writeByte(255);
    out.writeByte(255);
    out.writeByte(255);
    out.writeString(",");
    out.writeShort(0);
    out.writeShort(0);
    out.writeShort(_width);
    out.writeShort(_height);
    out.writeByte(0);
    const lzwMinCodeSize = 2;
    const raster = getLZWRaster(lzwMinCodeSize);
    out.writeByte(lzwMinCodeSize);
    let offset = 0;
    while (raster.length - offset > 255) {
      out.writeByte(255);
      out.writeBytes(raster, offset, 255);
      offset += 255;
    }
    out.writeByte(raster.length - offset);
    out.writeBytes(raster, offset, raster.length - offset);
    out.writeByte(0);
    out.writeString(";");
  };
  const bitOutputStream = function(out) {
    const _out = out;
    let _bitLength = 0;
    let _bitBuffer = 0;
    const _this2 = {};
    _this2.write = function(data, length) {
      if (data >>> length != 0) {
        throw "length over";
      }
      while (_bitLength + length >= 8) {
        _out.writeByte(255 & (data << _bitLength | _bitBuffer));
        length -= 8 - _bitLength;
        data >>>= 8 - _bitLength;
        _bitBuffer = 0;
        _bitLength = 0;
      }
      _bitBuffer = data << _bitLength | _bitBuffer;
      _bitLength = _bitLength + length;
    };
    _this2.flush = function() {
      if (_bitLength > 0) {
        _out.writeByte(_bitBuffer);
      }
    };
    return _this2;
  };
  const getLZWRaster = function(lzwMinCodeSize) {
    const clearCode = 1 << lzwMinCodeSize;
    const endCode = (1 << lzwMinCodeSize) + 1;
    let bitLength = lzwMinCodeSize + 1;
    const table = lzwTable();
    for (let i = 0; i < clearCode; i += 1) {
      table.add(String.fromCharCode(i));
    }
    table.add(String.fromCharCode(clearCode));
    table.add(String.fromCharCode(endCode));
    const byteOut = byteArrayOutputStream();
    const bitOut = bitOutputStream(byteOut);
    bitOut.write(clearCode, bitLength);
    let dataIndex = 0;
    let s = String.fromCharCode(_data[dataIndex]);
    dataIndex += 1;
    while (dataIndex < _data.length) {
      const c = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;
      if (table.contains(s + c)) {
        s = s + c;
      } else {
        bitOut.write(table.indexOf(s), bitLength);
        if (table.size() < 4095) {
          if (table.size() == 1 << bitLength) {
            bitLength += 1;
          }
          table.add(s + c);
        }
        s = c;
      }
    }
    bitOut.write(table.indexOf(s), bitLength);
    bitOut.write(endCode, bitLength);
    bitOut.flush();
    return byteOut.toByteArray();
  };
  const lzwTable = function() {
    const _map = {};
    let _size = 0;
    const _this2 = {};
    _this2.add = function(key) {
      if (_this2.contains(key)) {
        throw "dup key:" + key;
      }
      _map[key] = _size;
      _size += 1;
    };
    _this2.size = function() {
      return _size;
    };
    _this2.indexOf = function(key) {
      return _map[key];
    };
    _this2.contains = function(key) {
      return typeof _map[key] != "undefined";
    };
    return _this2;
  };
  return _this;
};
var createDataURL = function(width, height, getPixel) {
  const gif = gifImage(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      gif.setPixel(x, y, getPixel(x, y));
    }
  }
  const b = byteArrayOutputStream();
  gif.write(b);
  const base64 = base64EncodeOutputStream();
  const bytes = b.toByteArray();
  for (let i = 0; i < bytes.length; i += 1) {
    base64.writeByte(bytes[i]);
  }
  base64.flush();
  return "data:image/gif;base64," + base64;
};
var qrcode_default = qrcode;
var stringToBytes = qrcode.stringToBytes;

// src/tunnel.ts
import { spawn as spawn2 } from "node:child_process";
import { accessSync, constants as constants2, statSync } from "node:fs";
import { delimiter as delimiter2, join as join5 } from "node:path";
var DEFAULT_TIMEOUT_MS = 3e4;
var LOG_LIMIT2 = 32 * 1024;
var ANSI2 = /\u001b\[[0-9;?]*[A-Za-z]/gu;
var TRYCLOUDFLARE_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/iu;
function isExecutable2(path) {
  try {
    accessSync(path, process.platform === "win32" ? constants2.F_OK : constants2.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
function findCloudflared(configured) {
  if (configured !== void 0 && configured !== "") {
    return isExecutable2(configured) ? configured : void 0;
  }
  const names = process.platform === "win32" ? ["cloudflared.exe", "cloudflared"] : ["cloudflared"];
  for (const dir of (process.env.PATH ?? "").split(delimiter2).filter(Boolean)) {
    for (const name2 of names) {
      const candidate = join5(dir, name2);
      if (isExecutable2(candidate)) return candidate;
    }
  }
  if (process.platform !== "win32") {
    for (const candidate of ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"]) {
      if (isExecutable2(candidate)) return candidate;
    }
  }
  return void 0;
}
var NO_TUNNEL_AGENT_HINT = "(Tell the user how to install it; do not download or install it yourself.)";
function cloudflaredInstallCommand(platform = process.platform) {
  if (platform === "win32") return "winget install --id Cloudflare.cloudflared";
  if (platform === "linux") return "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/";
  return "brew install cloudflared";
}
function cloudflaredInstallHint(platform = process.platform) {
  if (platform === "win32") {
    return "Install cloudflared with `winget install --id Cloudflare.cloudflared` (macOS: `brew install cloudflared`).";
  }
  if (platform === "linux") {
    return "Install cloudflared from https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/ (macOS: `brew install cloudflared`).";
  }
  return "Install cloudflared with `brew install cloudflared` (Windows: `winget install --id Cloudflare.cloudflared`; Linux: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).";
}
function requireCloudflared(configured, platform = process.platform) {
  const found = findCloudflared(configured);
  if (found !== void 0) return found;
  throw new StudioError(
    `cloudflared is required for a public link and was not found on this computer. ${cloudflaredInstallHint(platform)}`,
    "NO_TUNNEL"
  );
}
function tailLines(text, lines = 10) {
  return text.replace(ANSI2, "").trim().split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).slice(-lines).join(" | ").slice(0, 800);
}
async function openTunnel(port, options = {}) {
  const command = requireCloudflared(options.command);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  const child = spawn2(command, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
    stdio: ["ignore", "pipe", "pipe"],
    env
  });
  let stdoutLog = "";
  let stderrLog = "";
  let dead = false;
  let stopCalled = false;
  let killTimer;
  const exited = new Promise((resolve2) => {
    const onDone = () => {
      if (dead) return;
      dead = true;
      if (killTimer !== void 0) clearTimeout(killTimer);
      resolve2();
    };
    child.once("exit", onDone);
    child.once("close", onDone);
    child.once("error", onDone);
  });
  const stop = () => {
    if (stopCalled || dead) return;
    stopCalled = true;
    try {
      child.kill("SIGTERM");
    } catch {
    }
    killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }, 3e3);
    killTimer.unref();
  };
  const url = await new Promise((resolve2, reject) => {
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout?.off("data", onStdout);
      child.stderr?.off("data", onStderr);
      fn();
    };
    const checkChunk = (combined) => {
      const cleaned = combined.replace(ANSI2, "");
      const match = TRYCLOUDFLARE_URL.exec(cleaned);
      if (match) {
        finish(() => {
          resolve2(match[0].toLowerCase());
        });
      }
    };
    const onStdout = (chunk) => {
      stdoutLog += chunk.toString("utf8");
      if (stdoutLog.length > LOG_LIMIT2 * 2) stdoutLog = stdoutLog.slice(-LOG_LIMIT2);
      checkChunk(stdoutLog);
    };
    const onStderr = (chunk) => {
      stderrLog += chunk.toString("utf8");
      if (stderrLog.length > LOG_LIMIT2 * 2) stderrLog = stderrLog.slice(-LOG_LIMIT2);
      checkChunk(stderrLog);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      stop();
      void Promise.race([exited, new Promise((r) => setTimeout(r, 300))]).then(() => {
        child.stdout?.off("data", onStdout);
        child.stderr?.off("data", onStderr);
        const detail = tailLines(stderrLog || stdoutLog, 10);
        reject(new StudioError(
          `Timed out after ${Math.round(timeoutMs / 1e3)}s waiting for cloudflared to open a tunnel` + (detail ? `: ${detail}` : "."),
          "TUNNEL_TIMEOUT"
        ));
      });
    }, timeoutMs);
    const onAbort = () => {
      finish(() => {
        stop();
        const error = new StudioError("Public tunnel was cancelled before it started.", "CANCELLED");
        void Promise.race([exited, new Promise((r) => setTimeout(r, 300))]).then(() => {
          reject(error);
        });
      });
    };
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.once("error", (err) => {
      finish(() => {
        stop();
        if (err.code === "ENOENT") {
          reject(new StudioError(`cloudflared not found at ${command}. ${cloudflaredInstallHint()}`, "NO_TUNNEL"));
          return;
        }
        reject(new StudioError(`Could not start cloudflared: ${err.message}`, "TUNNEL_FAILED"));
      });
    });
    child.once("close", (code) => {
      finish(() => {
        const detail = tailLines(stderrLog || stdoutLog, 10);
        reject(new StudioError(
          `cloudflared exited (code ${code ?? "null"}) before giving a tunnel URL` + (detail ? `: ${detail}` : "."),
          "TUNNEL_FAILED"
        ));
      });
    });
  });
  return { url, pid: child.pid, stop, exited };
}

// src/share.ts
var SHARE_HEARTBEAT_INTERVAL_MS = 2e4;
function shareHeartbeatPath(dir) {
  return join6(paths.studio(dir), "share-alive.json");
}
var shares = /* @__PURE__ */ new Map();
var pending = /* @__PURE__ */ new Map();
var nextGeneration = 0;
function lanAddress() {
  const candidates = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && !entry.internal) candidates.push(entry.address);
    }
  }
  const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/u.test(ip);
  return candidates.find(isPrivate) ?? candidates[0];
}
function qrSvg(text) {
  const qr = qrcode_default(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
function shareInfo(dir) {
  const share = shares.get(dir);
  return share ? { url: share.url, qrSvg: share.qrSvg, expiresAt: share.expiresAt, scope: share.scope } : null;
}
function writeHeartbeat(dir, url) {
  try {
    const file = shareHeartbeatPath(dir);
    mkdirSync(paths.studio(dir), { recursive: true });
    const temp = `${file}.${randomBytes2(4).toString("hex")}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ url, at: (/* @__PURE__ */ new Date()).toISOString() })}
`);
    renameSync(temp, file);
  } catch {
  }
}
function removeHeartbeat(dir) {
  try {
    rmSync(shareHeartbeatPath(dir), { force: true });
  } catch {
  }
}
function closeRegisteredShare(dir) {
  const share = shares.get(dir);
  if (!share) return false;
  shares.delete(dir);
  clearTimeout(share.timer);
  clearInterval(share.heartbeat);
  removeHeartbeat(dir);
  share.tunnel?.stop();
  share.server.closeAllConnections();
  share.server.close();
  return true;
}
function stopShare(dir) {
  const hadPending = pending.delete(dir);
  const hadShare = closeRegisteredShare(dir);
  return hadPending || hadShare;
}
function stopAllShares() {
  for (const dir of /* @__PURE__ */ new Set([...pending.keys(), ...shares.keys()])) stopShare(dir);
}
async function startShare(dir, minutes, hostOrOptions) {
  const options = typeof hostOrOptions === "string" ? { host: hostOrOptions } : hostOrOptions ?? {};
  const scope = options.scope ?? "lan";
  const bindHost = scope === "public" ? "127.0.0.1" : options.host ?? lanAddress();
  const generation = ++nextGeneration;
  pending.set(dir, generation);
  const cancelled = () => pending.get(dir) !== generation || Boolean(options.signal?.aborted);
  try {
    if (bindHost === void 0) throw new StudioError("This computer has no local network address; connect to Wi-Fi first.", "NO_NETWORK");
    try {
      await readFile6(paths.artifact(dir));
    } catch {
      throw new StudioError("Build the game before sharing it.", "NO_BUILD");
    }
    if (cancelled()) throw new StudioError("Share was cancelled before it started.", "CANCELLED");
    const command = scope === "public" ? requireCloudflared(options.cloudflaredPath) : void 0;
    closeRegisteredShare(dir);
    const token = randomBytes2(18).toString("base64url");
    const server = createServer((req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      if (req.url === `/${token}`) {
        res.writeHead(302, { location: `/${token}/` }).end();
        return;
      }
      if (req.url !== `/${token}/`) {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
        return;
      }
      readFile6(paths.artifact(dir)).then((html) => {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-robots-tag": "noindex, nofollow"
        });
        res.end(req.method === "HEAD" ? void 0 : html);
      }, () => {
        res.writeHead(404).end();
      });
    });
    const closeServer = () => {
      server.closeAllConnections();
      server.close();
    };
    await new Promise((resolve2, reject) => {
      server.once("error", reject);
      server.listen(0, bindHost, () => {
        server.off("error", reject);
        resolve2();
      });
    });
    if (cancelled()) {
      closeServer();
      throw new StudioError("Share was cancelled before it started.", "CANCELLED");
    }
    const port = server.address().port;
    let tunnel;
    if (scope === "public") {
      try {
        tunnel = await openTunnel(port, { command, timeoutMs: options.tunnelTimeoutMs, signal: options.signal });
      } catch (error) {
        closeServer();
        throw error;
      }
      if (cancelled()) {
        tunnel.stop();
        closeServer();
        throw new StudioError("Share was cancelled before it started.", "CANCELLED");
      }
    }
    const ttl = options.ttlMs ?? Math.min(240, Math.max(1, Math.round(minutes))) * 6e4;
    const heartbeatMs = Math.max(10, options.heartbeatMs ?? SHARE_HEARTBEAT_INTERVAL_MS);
    const url = tunnel ? `${tunnel.url}/${token}/` : `http://${bindHost}:${port}/${token}/`;
    const stopThis = () => {
      if (shares.get(dir) !== share) return;
      stopShare(dir);
      options.onStopped?.();
    };
    writeHeartbeat(dir, url);
    const heartbeat = setInterval(() => {
      writeHeartbeat(dir, url);
    }, heartbeatMs);
    heartbeat.unref();
    const share = {
      url,
      qrSvg: qrSvg(url),
      expiresAt: new Date(Date.now() + ttl).toISOString(),
      scope,
      server,
      ...tunnel ? { tunnel } : {},
      timer: setTimeout(stopThis, ttl),
      heartbeat
    };
    share.timer.unref();
    shares.set(dir, share);
    if (tunnel) void tunnel.exited.then(stopThis);
    return shareInfo(dir);
  } finally {
    if (pending.get(dir) === generation) pending.delete(dir);
  }
}

// src/assets.ts
var SPRITE_SIZE = "1024x1024";
var BACKGROUND_SIZE = "1536x1024";
var MAX_CANDIDATES_IN_STATE = 12;
var MAX_JOBS_IN_STATE = 6;
var BACKGROUND_MAX_WIDTH = 1024;
var REFERENCE_HINT = "Follow the attached reference image for the subject's design, proportions, colours and art style; keep the framing and background rules above.";
var EDITED_LICENSE = "Changed inside this project (by hand or by the agent) after it was recorded; its terms follow the project and whatever it was based on.";
var VARIATIONS = {
  sprite: [
    "Take 1: simple, classic design with a calm pose.",
    "Take 2: livelier pose and slightly exaggerated, playful proportions.",
    "Take 3: richer surface detail and one distinctive accessory or marking.",
    "Take 4: bolder silhouette and stronger colour contrast."
  ],
  scene: [
    "Take 1: sparse and calm, with large quiet areas.",
    "Take 2: small details spread evenly across the ground.",
    "Take 3: a few soft paths or clearings crossing the area.",
    "Take 4: gentle variation in ground texture and tone."
  ]
};
function composePrompt(manifest, slot, spec, prompt) {
  const style = manifest.style ? `Art style: ${manifest.style}. ` : "";
  if (spec.texture) {
    return `${style}Surface: ${prompt}. A seamless, tileable ground texture for the 3D world of "${manifest.title}", seen straight from above with no perspective: even lighting, no shadows from objects, no objects standing on it, no characters, no text, no border, edges that wrap without visible seams, filling the whole frame.`;
  }
  if (spec.transparent) {
    return `${style}Subject: ${prompt}. A single game sprite for a top-down 2D arcade game (the ${spec.label.toLowerCase()} of "${manifest.title}"): exactly one subject, centered, whole body visible with empty margin on every side, facing the viewer, bold readable silhouette that stays clear when small, clean shading, no text, no frame, no ground, no cast shadow, isolated on a fully transparent background.`;
  }
  return `${style}Scene: ${prompt}. The ground of the play area for the top-down 2D arcade game "${manifest.title}", seen straight from above, evenly lit, calm low-contrast details so small characters stay readable on top of it, no characters, no creatures, no text, no UI, no border, no vignette, filling the whole frame.`;
}
function variantPrompt(generation, index, count) {
  if (count <= 1) return generation.fullPrompt;
  const takes = generation.spec.transparent ? VARIATIONS.sprite : VARIATIONS.scene;
  return `${generation.fullPrompt} ${takes[index % takes.length]}`;
}
async function prepareGeneration(dir, slot, prompt, quality) {
  const manifest = await loadManifest(dir);
  const spec = requireSlot(manifest, slot);
  const text = prompt.trim();
  if (text.length === 0) throw new StudioError("Describe what the asset should look like", "BAD_PROMPT");
  return {
    slot,
    spec,
    prompt: text,
    fullPrompt: composePrompt(manifest, slot, spec, text),
    size: spec.transparent ? SPRITE_SIZE : BACKGROUND_SIZE,
    quality
  };
}
function isPng(data) {
  return data.length > 8 && data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71;
}
async function addCandidate(dir, generation, generated) {
  const { slot, spec } = generation;
  const id = shortId();
  const folder = paths.candidates(dir, slot);
  const image = generated.image;
  let file;
  let checks;
  if (spec.transparent) {
    await writeFileAtomic(join7(folder, `${id}.raw${isPng(image) ? ".png" : ".bin"}`), image);
    if (!isPng(image)) {
      file = join7(folder, `${id}.raw.bin`);
      checks = { pass: false, problems: ["not a PNG, so it cannot be transparent"], width: 0, height: 0 };
    } else {
      const raster = decodePng(image);
      const sprite = checkSprite(raster);
      file = join7(folder, `${id}.png`);
      await writeFileAtomic(file, encodePng(fitSprite(raster, spec.size[0])));
      const { problems, pass, ...metrics } = sprite;
      checks = { pass, problems, width: raster.width, height: raster.height, sprite: metrics };
    }
  } else if (isPng(image)) {
    const raster = shrinkToWidth(decodePng(image), BACKGROUND_MAX_WIDTH);
    file = join7(folder, `${id}.png`);
    await writeFileAtomic(file, encodePng(raster));
    checks = { pass: true, problems: [], width: raster.width, height: raster.height };
  } else {
    file = join7(folder, `${id}.jpg`);
    await writeFileAtomic(file, image);
    const dims = jpegSize(image);
    const problems = dims === void 0 ? ["not a readable PNG or JPEG"] : [];
    checks = { pass: problems.length === 0, problems, width: dims?.width ?? 0, height: dims?.height ?? 0 };
  }
  const number = generated.number ?? (await reserveNumbers(dir, slot, 1))[0];
  const meta = {
    id,
    number,
    slot,
    file,
    prompt: generation.prompt,
    fullPrompt: generated.fullPrompt ?? generation.fullPrompt,
    provider: generated.provider,
    model: generated.model,
    quality: generation.quality,
    size: generation.size,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    checks,
    usage: generated.usage,
    ...generated.agentTokens !== void 0 ? { agentTokens: generated.agentTokens } : {},
    ...generated.seconds !== void 0 ? { seconds: generated.seconds } : {},
    ...generated.reference ? { reference: generated.reference } : {}
  };
  await writeJson(join7(folder, `${id}.json`), meta);
  return meta;
}
function reserveNumbers(dir, slot, count) {
  const counter = join7(paths.candidates(dir, slot), ".next-number");
  return serialized(counter, async () => {
    let next;
    try {
      next = Number(await readFile7(counter, "utf8"));
    } catch {
      next = NaN;
    }
    if (!Number.isInteger(next) || next < 1) next = Math.max(0, ...(await listCandidates(dir, slot)).map((meta) => meta.number)) + 1;
    await writeFileAtomic(counter, String(next + count));
    return Array.from({ length: count }, (_, index) => next + index);
  });
}
async function generateCandidates(dir, slot, prompt, options, generate) {
  const generation = await prepareGeneration(dir, slot, prompt, options.quality);
  const numbers = await reserveNumbers(dir, slot, options.count);
  const results = await Promise.allSettled(Array.from({ length: options.count }, async (_, index) => {
    const fullPrompt = variantPrompt(generation, index, options.count) + (options.reference ? ` ${REFERENCE_HINT}` : "");
    const response = await generate({
      prompt: fullPrompt,
      size: generation.size,
      n: 1,
      quality: options.quality,
      background: generation.spec.transparent ? "transparent" : "opaque",
      format: generation.spec.transparent ? "png" : "jpeg",
      ...options.reference ? { reference: options.reference } : {}
    });
    const image = response.images[0];
    if (image === void 0) throw new StudioError("The image service returned no image", "PROVIDER");
    return addCandidate(dir, generation, {
      image,
      provider: response.provider,
      model: response.model,
      usage: response.usage,
      fullPrompt,
      number: numbers[index],
      ...options.reference ? { reference: { name: options.reference.name, sha256: options.reference.sha256 } } : {}
    });
  }));
  const candidates = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  await writeState(dir);
  const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (candidates.length === 0 && failures.length > 0) throw failures[0];
  return {
    candidates: candidates.sort((a, b) => a.number - b.number),
    errors: failures.map((error) => error instanceof Error ? error.message : String(error))
  };
}
async function readCandidate(dir, slot, ref) {
  const numbered = /^#?(\d+)$/u.exec(ref.trim());
  if (numbered) {
    const meta = (await listCandidates(dir, slot)).find((item) => item.number === Number(numbered[1]));
    if (meta === void 0) throw new StudioError(`Slot "${slot}" has no candidate #${numbered[1]}`, "BAD_CANDIDATE");
    return meta;
  }
  if (!/^[a-z0-9-]+$/u.test(ref)) throw new StudioError(`Invalid candidate id "${ref}"`, "BAD_CANDIDATE");
  try {
    const meta = await readJson(join7(paths.candidates(dir, slot), `${ref}.json`));
    return (await listCandidates(dir, slot)).find((item) => item.id === meta.id) ?? meta;
  } catch (error) {
    if (error instanceof StudioError && error.code === "NOT_FOUND") throw new StudioError(`No candidate "${ref}" for slot "${slot}"`, "BAD_CANDIDATE");
    throw error;
  }
}
function ledgerLock(dir, task) {
  return serialized(`${dir}\0ledger`, task);
}
function withProjectLock(dir, task) {
  return ledgerLock(dir, task);
}
async function applyCandidate(dir, slot, ref) {
  const applied = await ledgerLock(dir, () => applyNow(dir, slot, ref));
  const build = await buildProject(dir, `Applied ${applied.candidate.slot} #${applied.candidate.number}`);
  await writeState(dir, build);
  return { ...applied, build };
}
async function applyNow(dir, slot, ref) {
  await reconcileNow(dir);
  const manifest = await loadManifest(dir);
  const spec = requireSlot(manifest, slot);
  const candidate = await readCandidate(dir, slot, ref);
  if (!candidate.checks.pass) {
    throw new StudioError(`Candidate #${candidate.number} failed its checks (${candidate.checks.problems.join("; ")}); generate another one`, "CHECKS_FAILED");
  }
  const ledger = await loadLedger(dir);
  await pushHistory(dir, slot, spec, ledger.assets[slot] ?? null, await readFile7(join7(dir, spec.file)));
  const file = `assets/${slot}-${candidate.id}${extname3(candidate.file)}`;
  await copyFile(candidate.file, join7(dir, file));
  manifest.slots[slot] = { ...spec, file, ...spec.transparent || spec.texture ? {} : { tile: false } };
  const record = compact({
    slot,
    file,
    source: "generated",
    provider: candidate.provider,
    model: candidate.model,
    prompt: candidate.prompt,
    candidate: candidate.id,
    appliedAt: (/* @__PURE__ */ new Date()).toISOString(),
    license: `Generated with ${candidate.provider} ${candidate.model}. Check that provider's terms before commercial use.` + (candidate.reference ? ` Follows the reference image "${candidate.reference.name}"; make sure you may use it.` : ""),
    sha256: await snapshotAsset(dir, file),
    ...candidate.reference ? { reference: candidate.reference } : {}
  });
  ledger.assets[slot] = record;
  await writeJson(paths.manifest(dir), manifest);
  await writeJson(paths.ledger(dir), ledger);
  await removeIfUnused(dir, spec.file, manifest);
  return { record, candidate };
}
async function pushHistory(dir, slot, spec, record, content) {
  const stamp = `${(/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/gu, "-")}-${shortId()}`;
  const folder = paths.history(dir, slot);
  const saved = join7(folder, `${stamp}-${basename2(spec.file)}`);
  await writeFileAtomic(saved, content);
  const entry = { savedAt: (/* @__PURE__ */ new Date()).toISOString(), file: saved, spec, record };
  await writeJson(join7(folder, `${stamp}.json`), entry);
}
async function removeIfUnused(dir, file, manifest) {
  if (Object.values(manifest.slots).some((spec) => spec.file === file)) return;
  await rm3(join7(dir, file), { force: true });
}
async function historyEntries(dir, slot) {
  let names;
  try {
    names = await readdir4(paths.history(dir, slot));
  } catch {
    return [];
  }
  return names.filter((name2) => name2.endsWith(".json")).sort();
}
async function revertSlot(dir, slot) {
  const restored = await ledgerLock(dir, () => revertNow(dir, slot));
  const build = await buildProject(dir, `Reverted ${slot}`);
  await writeState(dir, build);
  return { restored, build };
}
async function revertNow(dir, slot) {
  await reconcileNow(dir);
  const manifest = await loadManifest(dir);
  const current = requireSlot(manifest, slot);
  const entries = await historyEntries(dir, slot);
  const last = entries.at(-1);
  if (last === void 0) throw new StudioError(`Slot "${slot}" has no earlier version to go back to`, "NO_HISTORY");
  const entryPath = join7(paths.history(dir, slot), last);
  const entry = await readJson(entryPath);
  const content = await readFile7(entry.file);
  await writeFileAtomic(join7(dir, entry.spec.file), content);
  manifest.slots[slot] = entry.spec;
  const ledger = await loadLedger(dir);
  if (entry.record) ledger.assets[slot] = await restoredRecord(dir, manifest, slot, entry.record, entry.spec.file, content);
  else delete ledger.assets[slot];
  await writeJson(paths.manifest(dir), manifest);
  await writeJson(paths.ledger(dir), ledger);
  await removeIfUnused(dir, current.file, manifest);
  await rm3(entry.file, { force: true });
  await rm3(entryPath, { force: true });
  return entry.spec.file;
}
async function restoredRecord(dir, manifest, slot, record, file, content) {
  const hash = await snapshotAsset(dir, file);
  if (record.sha256 !== void 0 || record.source === "edited") return { ...record, sha256: hash };
  const original = await recordedContent(dir, manifest, slot, record);
  if (original === void 0 || sha256(original) === sha256(content)) return { ...record, sha256: hash };
  return {
    slot,
    file,
    source: "edited",
    appliedAt: (/* @__PURE__ */ new Date()).toISOString(),
    license: EDITED_LICENSE,
    sha256: hash,
    basedOn: { source: record.source, file: record.file, license: record.license }
  };
}
async function readIfExists(path) {
  try {
    return await readFile7(path);
  } catch {
    return void 0;
  }
}
async function recordedContent(dir, manifest, slot, record) {
  if (record.sha256) {
    const snapshot = await readIfExists(join7(paths.snapshots(dir), `${record.sha256}${extname3(record.file)}`));
    if (snapshot) return snapshot;
  }
  if (record.source === "template") return readIfExists(join7(templateDir(manifest.template), record.file));
  if (record.source === "generated" && record.candidate) {
    return readIfExists(join7(paths.candidates(dir, slot), `${record.candidate}${extname3(record.file)}`));
  }
  return void 0;
}
function reconcileLedger(dir) {
  return ledgerLock(dir, () => reconcileNow(dir));
}
async function reconcileNow(dir) {
  const manifest = await loadManifest(dir);
  const ledger = await loadLedger(dir);
  const edited = [];
  let dirty = false;
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    const content = await readIfExists(join7(dir, spec.file));
    if (content === void 0) continue;
    const hash = sha256(content);
    const record = ledger.assets[slot] ?? null;
    if (record && record.file === spec.file) {
      if (record.sha256 === hash) continue;
      const original = await recordedContent(dir, manifest, slot, record);
      if (record.sha256 === void 0 && (original === void 0 || sha256(original) === hash)) {
        ledger.assets[slot] = { ...record, sha256: await snapshotAsset(dir, spec.file) };
        dirty = true;
        continue;
      }
    }
    if (record) {
      const original = await recordedContent(dir, manifest, slot, record);
      if (original) await pushHistory(dir, slot, { ...spec, file: record.file }, record, original);
    }
    ledger.assets[slot] = {
      slot,
      file: spec.file,
      source: "edited",
      appliedAt: (/* @__PURE__ */ new Date()).toISOString(),
      license: EDITED_LICENSE,
      sha256: await snapshotAsset(dir, spec.file),
      ...record ? { basedOn: { source: record.source, file: record.file, license: record.license } } : {}
    };
    edited.push(slot);
    dirty = true;
  }
  if (dirty) await writeJson(paths.ledger(dir), ledger);
  return edited;
}
async function writeJobRecord(dir, record) {
  await writeJson(join7(paths.jobs(dir), `${record.id}.json`), record);
}
function hostAlive(pid) {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
async function recoverInterruptedRuns(dir) {
  let names;
  try {
    names = await readdir4(paths.jobs(dir));
  } catch {
    return;
  }
  for (const name2 of names.filter((entry) => entry.endsWith(".json"))) {
    const record = await readJson(join7(paths.jobs(dir), name2)).catch(() => void 0);
    if (record?.status !== "running" || record.runs === void 0 || record.prompt === void 0 || hostAlive(record.hostPid)) continue;
    let generation;
    try {
      generation = await prepareGeneration(dir, record.slot, record.prompt, "auto");
    } catch {
      continue;
    }
    let recovered = 0;
    for (const run of record.runs.filter((entry) => entry.done !== true)) {
      const file = await findImage(paths.codexRun(dir, run.run)).catch(() => void 0);
      if (file === void 0) continue;
      try {
        await addCandidate(dir, generation, {
          image: new Uint8Array(await readFile7(file)),
          provider: "codex",
          model: "image_gen",
          usage: null,
          fullPrompt: run.fullPrompt,
          number: run.number,
          ...record.reference ? { reference: record.reference } : {}
        });
      } catch {
        continue;
      }
      run.done = true;
      recovered += 1;
      await rm3(paths.codexRun(dir, run.run), { recursive: true, force: true });
    }
    record.done += recovered;
    record.failed = record.count - record.done;
    record.recovered = recovered;
    record.status = "interrupted";
    record.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
    await writeJobRecord(dir, record);
  }
}
async function listJobs(dir) {
  let names;
  try {
    names = await readdir4(paths.jobs(dir));
  } catch {
    return [];
  }
  const records = await Promise.all(names.filter((name2) => name2.endsWith(".json")).map((name2) => readJson(join7(paths.jobs(dir), name2)).catch(() => void 0)));
  return records.filter((record) => record !== void 0).map((record) => record.status === "running" && record.hostPid !== process.pid ? { ...record, status: "interrupted" } : record).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_JOBS_IN_STATE);
}
async function listCandidates(dir, slot) {
  let names;
  try {
    names = await readdir4(paths.candidates(dir, slot));
  } catch {
    return [];
  }
  const metas = (await Promise.all(names.filter((name2) => name2.endsWith(".json")).map((name2) => readJson(join7(paths.candidates(dir, slot), name2)).catch(() => void 0)))).filter((meta) => meta !== void 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return metas.map((meta, index) => ({ ...meta, number: meta.number ?? index + 1 })).sort((a, b) => a.number - b.number);
}
function writeState(dir, build) {
  return serialized(`${dir}\0state`, () => writeStateNow(dir, build));
}
async function writeStateNow(dir, build) {
  await reconcileLedger(dir);
  await recoverInterruptedRuns(dir);
  const manifest = await loadManifest(dir);
  const ledger = await loadLedger(dir);
  let previous;
  try {
    previous = await readJson(paths.state(dir));
  } catch {
    previous = void 0;
  }
  const slots = {};
  const spend = { openaiImages: 0, openaiUsd: 0, codexImages: 0, codexTokens: 0 };
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    const candidates = await listCandidates(dir, slot);
    for (const meta of candidates) {
      if (meta.provider === "openai") {
        spend.openaiImages += 1;
        spend.openaiUsd += openaiCost(meta.model, meta.usage) ?? 0;
      } else if (meta.provider === "codex") {
        spend.codexImages += 1;
        spend.codexTokens += meta.agentTokens ?? 0;
      }
    }
    slots[slot] = {
      label: spec.label,
      file: spec.file,
      transparent: spec.transparent,
      record: ledger.assets[slot] ?? null,
      history: (await historyEntries(dir, slot)).length,
      candidates: candidates.slice(-MAX_CANDIDATES_IN_STATE).map((meta) => ({
        id: meta.id,
        number: meta.number,
        file: meta.file,
        prompt: meta.prompt,
        createdAt: meta.createdAt,
        model: meta.model,
        provider: meta.provider,
        pass: meta.checks.pass,
        problems: meta.checks.problems
      }))
    };
  }
  spend.openaiUsd = Math.round(spend.openaiUsd * 1e4) / 1e4;
  const jobs = (await listJobs(dir)).filter((job) => job.status === "running" || !(slots[job.slot]?.candidates ?? []).some((meta) => meta.createdAt > (job.finishedAt ?? job.startedAt)));
  const state = {
    schema: 1,
    project: dir,
    title: manifest.title,
    orientation: manifest.orientation === "landscape" ? "landscape" : "portrait",
    build: build ?? previous?.build ?? null,
    slots,
    spend,
    jobs,
    versions: (await listVersions(dir)).slice(0, 15).map((v) => ({ number: v.number, note: v.note, createdAt: v.createdAt, buildId: v.buildId })),
    share: shareInfo(dir),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  await writeJson(paths.state(dir), state);
  return state;
}

// src/generation.ts
import { mkdir as mkdir4, rm as rm4, writeFile as writeFile3 } from "node:fs/promises";
import { join as join8 } from "node:path";
async function runCodexBatch(dir, generation, batch, jobId, signal, progress) {
  const numbers = await reserveNumbers(dir, generation.slot, batch.count);
  const record = {
    id: jobId,
    slot: generation.slot,
    provider: "codex",
    count: batch.count,
    done: 0,
    failed: 0,
    status: "running",
    startedAt: (/* @__PURE__ */ new Date()).toISOString(),
    hostPid: process.pid,
    prompt: generation.prompt,
    runs: numbers.map((number, index) => ({ run: `${jobId}-${index + 1}`, number, fullPrompt: variantPrompt(generation, index, batch.count) })),
    ...batch.reference ? { reference: { name: batch.reference.name, sha256: batch.reference.sha256 } } : {}
  };
  let saving = Promise.resolve();
  const save = () => {
    const snapshot = { ...record };
    saving = saving.then(async () => {
      await writeJobRecord(dir, snapshot);
      await writeState(dir);
    });
    return saving;
  };
  await save();
  progress?.(`0/${batch.count}`);
  const candidates = [];
  const errors = [];
  await Promise.all(Array.from({ length: batch.count }, async (_, index) => {
    const run = record.runs[index];
    const workDir = paths.codexRun(dir, run.run);
    const fullPrompt = run.fullPrompt;
    const referenceFile = batch.reference ? `reference.${batch.reference.mime.split("/")[1].replace("jpeg", "jpg")}` : void 0;
    try {
      if (batch.reference && referenceFile) {
        await mkdir4(workDir, { recursive: true });
        await writeFile3(join8(workDir, referenceFile), batch.reference.data);
      }
      const result = await codexGenerate({
        command: batch.command,
        workDir,
        prompt: fullPrompt,
        transparent: generation.spec.transparent,
        ...referenceFile ? { referenceFile } : {},
        ...batch.model ? { model: batch.model } : {},
        ...batch.effort ? { effort: batch.effort } : {},
        timeoutMs: batch.timeoutMs,
        signal
      });
      candidates.push(await addCandidate(dir, generation, {
        image: result.image,
        provider: "codex",
        model: "image_gen",
        usage: null,
        fullPrompt,
        number: numbers[index],
        agentTokens: result.tokens,
        seconds: result.seconds,
        ...batch.reference ? { reference: { name: batch.reference.name, sha256: batch.reference.sha256 } } : {}
      }));
      record.done += 1;
      run.done = true;
      progress?.(`${record.done + record.failed}/${batch.count}`);
      await rm4(workDir, { recursive: true, force: true });
    } catch (error) {
      record.failed += 1;
      progress?.(`${record.done + record.failed}/${batch.count}`);
      errors.push(error instanceof Error ? error.message : String(error));
    }
    await save();
  }));
  record.status = signal.aborted ? "killed" : candidates.length > 0 ? "completed" : "failed";
  record.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (errors.length > 0) record.detail = errors[0].slice(0, 400);
  await save();
  return { candidates: candidates.sort((a, b) => a.number - b.number), errors, status: record.status };
}

// src/github.ts
import { spawn as spawn3 } from "node:child_process";
import { randomBytes as randomBytes3 } from "node:crypto";
import { accessSync as accessSync2, constants as constants3, statSync as statSync2 } from "node:fs";
import { rm as rm5, writeFile as writeFile4 } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename as basename3, delimiter as delimiter3, join as join9 } from "node:path";
var DEFAULT_GITHUB_REPO = "dsh-games";
var REPO_MARKER_FILE = ".czm-dsh-game-studio.json";
var GAMES_FEED_FILE = "games.json";
var DEFAULT_PAGES_TIMEOUT_MS = 18e4;
var DEFAULT_PAGES_POLL_MS = 5e3;
var ANSI3 = /\u001b\[[0-9;?]*[A-Za-z]/gu;
var NO_GH_AGENT_HINT = "(Tell the user how to install gh and run `gh auth login`; do not download, install, or run `gh auth login` yourself.)";
var GH_AUTH_AGENT_HINT = "(Tell the user to run `gh auth login` in their terminal; do not run `gh auth login` yourself.)";
function isExecutable3(path) {
  try {
    accessSync2(path, process.platform === "win32" ? constants3.F_OK : constants3.X_OK);
    return statSync2(path).isFile();
  } catch {
    return false;
  }
}
function findGh(configured) {
  if (configured !== void 0 && configured !== "") {
    return isExecutable3(configured) ? configured : void 0;
  }
  const names = process.platform === "win32" ? ["gh.exe", "gh"] : ["gh"];
  for (const dir of (process.env.PATH ?? "").split(delimiter3).filter(Boolean)) {
    for (const name2 of names) {
      const candidate = join9(dir, name2);
      if (isExecutable3(candidate)) return candidate;
    }
  }
  if (process.platform !== "win32") {
    for (const candidate of ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]) {
      if (isExecutable3(candidate)) return candidate;
    }
  }
  return void 0;
}
function ghInstallCommand(platform = process.platform) {
  if (platform === "win32") return "winget install --id GitHub.cli";
  if (platform === "linux") return "https://cli.github.com";
  return "brew install gh";
}
function ghInstallHint(platform = process.platform) {
  if (platform === "win32") {
    return "Install GitHub CLI with `winget install --id GitHub.cli` (macOS: `brew install gh`; other platforms: https://cli.github.com), then sign in with `gh auth login`.";
  }
  if (platform === "linux") {
    return "Install GitHub CLI from https://cli.github.com (macOS: `brew install gh`; Windows: `winget install --id GitHub.cli`), then sign in with `gh auth login`.";
  }
  return "Install GitHub CLI with `brew install gh` (Windows: `winget install --id GitHub.cli`; other platforms: https://cli.github.com), then sign in with `gh auth login`.";
}
function requireGh(configured, platform = process.platform) {
  const found = findGh(configured);
  if (found !== void 0) return found;
  throw new StudioError(
    `GitHub CLI (gh) is required to publish to GitHub Pages and was not found on this computer. ${ghInstallHint(platform)}`,
    "NO_GH"
  );
}
function tailLines2(text, lines = 10) {
  return text.replace(ANSI3, "").trim().split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).slice(-lines).join(" | ").slice(0, 800);
}
var GH_RETRY_DELAYS_MS = [1e3, 3e3];
function isRetryableGhEndpoint(method, endpoint) {
  if (method === "GET") return true;
  if (method === "POST" && /^repos\/[^/]+\/[^/]+\/git\/(blobs|trees|commits)$/u.test(endpoint)) return true;
  if (method === "PATCH" && /^repos\/[^/]+\/[^/]+\/git\/refs\//u.test(endpoint)) return true;
  return false;
}
function isTransientGhError(error) {
  if (error instanceof StudioError) return false;
  const ghErr = error;
  const status = ghErr.status;
  if (status === 502 || status === 503 || status === 504) return true;
  if (status !== void 0 && status >= 400 && status < 500) return false;
  const combined = `${ghErr.stderr ?? ""}
${ghErr.stdout ?? ""}
${error instanceof Error ? error.message : String(error)}`;
  return /\bEOF\b|connection reset|ECONNRESET|ETIMEDOUT|TLS handshake|i\/o timeout|timed out|socket hang up|unexpected EOF|net\/http: TLS|stream error|HTTP (502|503|504)/iu.test(combined);
}
async function ghApiOnce(gh, method, endpoint, input, signal) {
  if (!isExecutable3(gh)) {
    throw new StudioError(
      `GitHub CLI (gh) is required to publish to GitHub Pages and was not found on this computer. ${ghInstallHint()}`,
      "NO_GH"
    );
  }
  let tempFile;
  if (input !== void 0) {
    tempFile = join9(tmpdir(), `dsh-gh-${process.pid}-${randomBytes3(6).toString("hex")}.json`);
    await writeFile4(tempFile, JSON.stringify(input), "utf8");
  }
  const args = ["api"];
  if (method !== "GET") args.push("-X", method);
  args.push(endpoint);
  if (tempFile !== void 0) args.push("--input", tempFile);
  const env = {
    ...process.env,
    NO_COLOR: "1",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1"
  };
  delete env.FORCE_COLOR;
  try {
    return await new Promise((resolve2, reject) => {
      const child = spawn3(gh, args, { stdio: ["ignore", "pipe", "pipe"], env });
      const stdoutChunks = [];
      const stderrChunks = [];
      let settled = false;
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = () => {
        finish(() => {
          try {
            child.kill("SIGTERM");
          } catch {
          }
          reject(new StudioError("GitHub publish was cancelled.", "CANCELLED"));
        });
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (chunk) => {
        stdoutChunks.push(chunk);
      });
      child.stderr?.on("data", (chunk) => {
        stderrChunks.push(chunk);
      });
      child.once("error", (err) => {
        finish(() => {
          if (err.code === "ENOENT") {
            reject(new StudioError(
              `GitHub CLI (gh) was not found at ${gh}. ${ghInstallHint()}`,
              "NO_GH"
            ));
            return;
          }
          reject(new StudioError(`Could not run gh: ${err.message}`, "GH_FAILED"));
        });
      });
      child.once("close", (code) => {
        finish(() => {
          const stdout = Buffer.concat(stdoutChunks).toString("utf8").replace(ANSI3, "").trim();
          const stderr = Buffer.concat(stderrChunks).toString("utf8").replace(ANSI3, "").trim();
          if (code === 0) {
            if (!stdout) {
              resolve2({});
              return;
            }
            try {
              resolve2(JSON.parse(stdout));
            } catch {
              reject(new StudioError(`gh api ${endpoint} returned invalid JSON: ${tailLines2(stdout, 5)}`, "GH_FAILED"));
            }
            return;
          }
          const combined = `${stderr}
${stdout}`;
          let status;
          const statusMatch = /HTTP (\d{3})/iu.exec(combined);
          if (statusMatch) status = Number(statusMatch[1]);
          if (status === void 0) {
            try {
              const parsed = JSON.parse(stdout);
              if (typeof parsed?.status === "number") status = parsed.status;
              else if (typeof parsed?.status === "string" && /^\d{3}$/u.test(parsed.status)) status = Number(parsed.status);
              else if (parsed?.message === "Not Found") status = 404;
            } catch {
            }
          }
          if (status === void 0 && /\b404\b|Not Found/iu.test(combined)) status = 404;
          if (status === void 0 && /\b409\b|Conflict|already exists/iu.test(combined)) status = 409;
          if (status === void 0 && /\b422\b|Unprocessable/iu.test(combined)) status = 422;
          const detail = tailLines2(stderr || stdout, 10);
          const error = Object.assign(
            new Error(`gh api ${method} ${endpoint} failed (exit ${code ?? "null"})${detail ? `: ${detail}` : ""}`),
            { status, stderr, stdout, exitCode: code }
          );
          reject(error);
        });
      });
    });
  } finally {
    if (tempFile !== void 0) {
      await rm5(tempFile, { force: true }).catch(() => void 0);
    }
  }
}
async function ghApi(gh, method, endpoint, input, signal) {
  const retryable = isRetryableGhEndpoint(method, endpoint);
  let attempt = 0;
  for (; ; ) {
    try {
      return await ghApiOnce(gh, method, endpoint, input, signal);
    } catch (error) {
      if (!retryable || attempt >= GH_RETRY_DELAYS_MS.length || !isTransientGhError(error)) {
        throw error;
      }
      const delayMs = GH_RETRY_DELAYS_MS[attempt];
      attempt += 1;
      await sleep(delayMs, signal);
    }
  }
}
async function ghLogin(gh) {
  if (!gh || !isExecutable3(gh)) {
    throw new StudioError(
      `GitHub CLI (gh) is required to publish to GitHub Pages and was not found on this computer. ${ghInstallHint()}`,
      "NO_GH"
    );
  }
  try {
    const user = await ghApi(gh, "GET", "user");
    if (typeof user?.login === "string" && user.login.trim().length > 0) {
      return user.login.trim();
    }
    throw new StudioError("GitHub CLI (gh) is not signed in. Run `gh auth login` in your terminal first.", "GH_NOT_LOGGED_IN");
  } catch (error) {
    if (error instanceof StudioError) throw error;
    const ghErr = error;
    const combined = `${ghErr.stderr ?? ""}
${ghErr.stdout ?? ""}
${error instanceof Error ? error.message : String(error)}`;
    if (ghErr.status === 401 || /gh auth login|not logged in|bad credentials|HTTP 401/iu.test(combined)) {
      throw new StudioError("GitHub CLI (gh) is not signed in. Run `gh auth login` in your terminal first.", "GH_NOT_LOGGED_IN");
    }
    const detail = tailLines2(ghErr.stderr || ghErr.stdout || (error instanceof Error ? error.message : String(error)), 6);
    throw new StudioError(
      `Could not connect to GitHub via gh${detail ? `: ${detail}` : ""}`,
      "GH_FAILED"
    );
  }
}
async function repoExists(gh, owner, repo, signal) {
  try {
    const data = await ghApi(gh, "GET", `repos/${owner}/${repo}`, void 0, signal);
    const defaultBranch = typeof data?.default_branch === "string" && data.default_branch.trim() ? data.default_branch.trim() : "main";
    return { exists: true, defaultBranch };
  } catch (error) {
    if (error.status === 404) return { exists: false, defaultBranch: "main" };
    if (error instanceof StudioError) throw error;
    throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
  }
}
async function createRepo(gh, repo, signal) {
  try {
    const data = await ghApi(gh, "POST", "user/repos", {
      name: repo,
      description: "Games made with DSH Game Studio",
      private: false,
      auto_init: true,
      has_issues: false,
      has_wiki: false,
      has_projects: false
    }, signal);
    const defaultBranch = typeof data?.default_branch === "string" && data.default_branch.trim() ? data.default_branch.trim() : "main";
    return { defaultBranch };
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
  }
}
function repoNotOursError(owner, repo) {
  const err = new StudioError(
    `Repository ${owner}/${repo} already exists and was not created by czm-dsh-game-studio (missing ${REPO_MARKER_FILE} marker). Set githubRepo in the plugin config to a different repository name.`,
    "REPO_NOT_OURS"
  );
  err.repo = `${owner}/${repo}`;
  return err;
}
function verifyRepoMarker(manifest, owner, repo) {
  if (!manifest || typeof manifest !== "object" || manifest.tool !== "czm-dsh-game-studio") {
    throw repoNotOursError(owner, repo);
  }
  const raw = manifest;
  const games = raw.games && typeof raw.games === "object" && !Array.isArray(raw.games) ? { ...raw.games } : {};
  const wall = raw.wall && typeof raw.wall === "object" && typeof raw.wall.publishedAt === "string" && typeof raw.wall.games === "number" ? { publishedAt: raw.wall.publishedAt, games: raw.wall.games } : null;
  return { tool: "czm-dsh-game-studio", version: 1, games, wall };
}
async function loadRepoManifest(gh, owner, repo, branch = "main", signal) {
  try {
    const ref = await ghApi(gh, "GET", `repos/${owner}/${repo}/git/ref/heads/${branch}`, void 0, signal);
    const commitSha = ref.object?.sha ?? ref.sha;
    if (!commitSha) throw repoNotOursError(owner, repo);
    const commit = await ghApi(gh, "GET", `repos/${owner}/${repo}/git/commits/${commitSha}`, void 0, signal);
    const baseTreeSha = commit.tree?.sha;
    if (!baseTreeSha) throw repoNotOursError(owner, repo);
    const tree = await ghApi(
      gh,
      "GET",
      `repos/${owner}/${repo}/git/trees/${baseTreeSha}?recursive=1`,
      void 0,
      signal
    );
    const entry = (tree.tree ?? []).find((item) => item.path === REPO_MARKER_FILE && item.type !== "tree" && typeof item.sha === "string");
    if (!entry?.sha) throw repoNotOursError(owner, repo);
    const blob = await ghApi(gh, "GET", `repos/${owner}/${repo}/git/blobs/${entry.sha}`, void 0, signal);
    if (typeof blob.content !== "string") throw repoNotOursError(owner, repo);
    const text = Buffer.from(blob.content.replace(/\s+/gu, ""), "base64").toString("utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw repoNotOursError(owner, repo);
    }
    return verifyRepoMarker(parsed, owner, repo);
  } catch (error) {
    if (error instanceof StudioError) throw error;
    if (error.status === 404) throw repoNotOursError(owner, repo);
    throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
  }
}
function emptyRepoManifest() {
  return { tool: "czm-dsh-game-studio", version: 1, games: {}, wall: null };
}
function projectSourceId(dir) {
  return sha256(dir).slice(0, 16);
}
function slugFromDir(dir) {
  const cleaned = basename3(dir).toLowerCase().replace(/[^a-z0-9-]/gu, "").replace(/^-+|-+$/gu, "");
  return cleaned || "game";
}
function pickGameSlug(dir, games) {
  const source = projectSourceId(dir);
  for (const [slug, info] of Object.entries(games)) {
    if (info.source === source) return slug;
  }
  const base = slugFromDir(dir);
  if (games[base] === void 0) return base;
  let index = 2;
  while (games[`${base}-${index}`] !== void 0) index += 1;
  return `${base}-${index}`;
}
function matchesRemovePrefix(filePath, prefix) {
  const clean = prefix.replace(/^\/+|\/+$/gu, "");
  if (!clean) return false;
  return filePath === clean || filePath.startsWith(`${clean}/`);
}
var INITIAL_REF_RETRY_INTERVAL_MS = 1e3;
var INITIAL_REF_RETRY_TIMEOUT_MS = 15e3;
function sleep(ms, signal) {
  return new Promise((resolve2, reject) => {
    if (signal?.aborted) {
      reject(new StudioError("GitHub publish was cancelled.", "CANCELLED"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve2();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new StudioError("GitHub publish was cancelled.", "CANCELLED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
async function readBranchRef(gh, owner, repo, branch, retryInitialRef, signal) {
  const deadline = Date.now() + INITIAL_REF_RETRY_TIMEOUT_MS;
  for (; ; ) {
    try {
      return await ghApi(
        gh,
        "GET",
        `repos/${owner}/${repo}/git/ref/heads/${branch}`,
        void 0,
        signal
      );
    } catch (error) {
      const status = error.status;
      if (retryInitialRef && (status === 404 || status === 409) && Date.now() < deadline) {
        await sleep(INITIAL_REF_RETRY_INTERVAL_MS, signal);
        continue;
      }
      throw error;
    }
  }
}
async function publishFiles(opts) {
  const { gh, owner, repo, branch = "main", retryInitialRef = false, files, remove, message, signal } = opts;
  try {
    const ref = await readBranchRef(gh, owner, repo, branch, retryInitialRef, signal);
    const currentCommit = ref.object?.sha ?? ref.sha;
    if (!currentCommit) throw new StudioError(`Could not read ${branch} branch of ${owner}/${repo}`, "GH_FAILED");
    const commitData = await ghApi(gh, "GET", `repos/${owner}/${repo}/git/commits/${currentCommit}`, void 0, signal);
    const baseTree = commitData.tree?.sha;
    if (!baseTree) throw new StudioError(`Could not read base tree of ${owner}/${repo}`, "GH_FAILED");
    const treeEntries = [];
    const uploadedPaths = /* @__PURE__ */ new Set();
    for (const file of files) {
      const path = file.path.replace(/^\/+/gu, "");
      const blob = await ghApi(gh, "POST", `repos/${owner}/${repo}/git/blobs`, {
        content: file.content.toString("base64"),
        encoding: "base64"
      }, signal);
      if (!blob.sha) throw new StudioError(`Could not create blob for ${path}`, "GH_FAILED");
      uploadedPaths.add(path);
      treeEntries.push({ path, mode: "100644", type: "blob", sha: blob.sha });
    }
    if (remove && remove.length > 0) {
      const fullTree = await ghApi(
        gh,
        "GET",
        `repos/${owner}/${repo}/git/trees/${baseTree}?recursive=1`,
        void 0,
        signal
      );
      for (const item of fullTree.tree ?? []) {
        if (!item.path || item.type === "tree" || uploadedPaths.has(item.path)) continue;
        if (remove.some((prefix) => matchesRemovePrefix(item.path, prefix))) {
          treeEntries.push({ path: item.path, mode: "100644", type: "blob", sha: null });
        }
      }
    }
    const createdTree = await ghApi(gh, "POST", `repos/${owner}/${repo}/git/trees`, {
      base_tree: baseTree,
      tree: treeEntries
    }, signal);
    if (!createdTree.sha) throw new StudioError(`Could not create git tree in ${owner}/${repo}`, "GH_FAILED");
    const createdCommit = await ghApi(gh, "POST", `repos/${owner}/${repo}/git/commits`, {
      message,
      tree: createdTree.sha,
      parents: [currentCommit]
    }, signal);
    if (!createdCommit.sha) throw new StudioError(`Could not create git commit in ${owner}/${repo}`, "GH_FAILED");
    try {
      await ghApi(gh, "PATCH", `repos/${owner}/${repo}/git/refs/heads/${branch}`, {
        sha: createdCommit.sha,
        force: false
      }, signal);
    } catch (error) {
      if (error.status === 422) {
        const latestRef = await readBranchRef(gh, owner, repo, branch, false, signal).catch(() => void 0);
        const latestSha = latestRef?.object?.sha ?? latestRef?.sha;
        if (latestSha === createdCommit.sha) {
          return { commit: createdCommit.sha };
        }
      }
      throw error;
    }
    return { commit: createdCommit.sha };
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
  }
}
async function ensurePages(gh, owner, repo, branch = "main", signal) {
  try {
    await ghApi(gh, "POST", `repos/${owner}/${repo}/pages`, {
      build_type: "legacy",
      source: { branch, path: "/" }
    }, signal);
  } catch (error) {
    if (error instanceof StudioError) throw error;
    if (error.status !== 409) {
      throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
    }
  }
  try {
    const pages = await ghApi(gh, "GET", `repos/${owner}/${repo}/pages`, void 0, signal);
    const raw = typeof pages?.html_url === "string" && pages.html_url.trim() ? pages.html_url.trim() : `https://${owner}.github.io/${repo}/`;
    return { url: raw.endsWith("/") ? raw : `${raw}/` };
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError(error instanceof Error ? error.message : String(error), "GH_FAILED");
  }
}
async function waitForPages(gh, owner, repo, sinceCommit, timeoutMs = DEFAULT_PAGES_TIMEOUT_MS, signal) {
  const pollMs = Math.min(DEFAULT_PAGES_POLL_MS, Math.max(20, Math.floor(timeoutMs / 3)));
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    if (signal?.aborted) throw new StudioError("GitHub publish was cancelled.", "CANCELLED");
    try {
      const latest = await ghApi(
        gh,
        "GET",
        `repos/${owner}/${repo}/pages/builds/latest`,
        void 0,
        signal
      );
      if (latest?.status === "errored" && (!latest.commit || latest.commit === sinceCommit)) {
        return "errored";
      }
      if (latest?.commit === sinceCommit && latest?.status === "built") {
        return "built";
      }
    } catch (error) {
      if (error instanceof StudioError && error.code === "CANCELLED") throw error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return "building";
    const wait = Math.min(pollMs, remaining);
    await new Promise((resolve2, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve2();
      }, wait);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new StudioError("GitHub publish was cancelled.", "CANCELLED"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}
function escapeHtml2(text) {
  return text.replace(/[&<>"']/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function guessDirectoryLang(manifest, fallback) {
  if (fallback === "zh" || fallback === "en") return fallback;
  const titles = Object.values(manifest.games).map((game) => game.title);
  return titles.some((title) => /[\u3400-\u9fff]/u.test(title)) ? "zh" : "en";
}
function renderDirectoryPage(manifest, lang) {
  const isZh = lang === "zh";
  const title = isZh ? "DSH \u6E38\u620F\u5DE5\u574A \xB7 \u5DF2\u53D1\u5E03\u6E38\u620F" : "DSH Game Studio \xB7 Published Games";
  const subtitle = isZh ? "\u7528 DSH \u6E38\u620F\u5DE5\u574A\u5236\u4F5C\u5E76\u53D1\u5E03\u7684\u7F51\u9875\u5C0F\u6E38\u620F\uFF0C\u70B9\u5F00\u5373\u53EF\u6E38\u73A9\u3002" : "Web games made and published with DSH Game Studio. Click any game to play.";
  const emptyText = isZh ? "\u8FD8\u6CA1\u6709\u5DF2\u53D1\u5E03\u7684\u6E38\u620F\u3002" : "No published games yet.";
  const entries = Object.entries(manifest.games).sort((a, b) => b[1].publishedAt.localeCompare(a[1].publishedAt));
  const wallBlock = manifest.wall ? `<a class="card wall" href="./wall/"><strong>${isZh ? `\u6E38\u620F\u5899\uFF08${manifest.wall.games} \u6B3E\uFF09` : `Game wall (${manifest.wall.games} games)`}</strong><span>${escapeHtml2(manifest.wall.publishedAt.slice(0, 10))}</span></a>` : "";
  const gameItems = entries.map(([slug, game]) => `<a class="card" href="./${encodeURIComponent(slug)}/"><strong>${escapeHtml2(game.title)}</strong><span>${escapeHtml2(game.publishedAt.slice(0, 10))}</span></a>`).join("\n");
  return [
    "<!doctype html>",
    `<html lang="${isZh ? "zh-CN" : "en"}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<title>${title}</title>`,
    "<style>",
    ":root{color-scheme:dark;--bg:#111317;--fg:#f2f3f5;--muted:#9aa0aa;--card:#1d1f24;--border:#2a2d33}",
    '*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",system-ui,sans-serif}',
    "main{max-width:760px;margin:0 auto;padding:32px 16px}",
    "h1{margin:0 0 6px;font-size:24px}p.sub{margin:0 0 24px;color:var(--muted)}",
    ".list{display:flex;flex-direction:column;gap:10px}",
    ".card{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;border-radius:10px;background:var(--card);border:1px solid var(--border);color:var(--fg);text-decoration:none}",
    ".card:hover,.card:focus-visible{border-color:#4c8bf5;outline:none}",
    ".card.wall{border-color:#3b5998}",
    ".card span{color:var(--muted);font-size:12px;flex:none}",
    "</style></head><body><main>",
    `<h1>${title}</h1><p class="sub">${subtitle}</p>`,
    wallBlock || gameItems ? `<div class="list">
${[wallBlock, gameItems].filter(Boolean).join("\n")}
</div>` : `<p class="sub">${emptyText}</p>`,
    "</main></body></html>",
    ""
  ].join("\n");
}
function renderGamesFeed(manifest, owner, fallbackLang) {
  const lang = guessDirectoryLang(manifest, fallbackLang);
  const isZh = lang === "zh";
  const name2 = isZh ? `${owner} \u7684\u5C0F\u6E38\u620F` : `${owner}'s games`;
  const entries = Object.entries(manifest.games).sort((a, b) => b[1].publishedAt.localeCompare(a[1].publishedAt));
  let updatedAt = manifest.wall?.publishedAt ?? "";
  const games = entries.map(([slug, game]) => {
    if (game.publishedAt > updatedAt) updatedAt = game.publishedAt;
    return {
      slug,
      title: game.title,
      url: `${encodeURIComponent(slug)}/`,
      cover: typeof game.cover === "string" && game.cover ? game.cover : null,
      ...game.dimension === "2d" || game.dimension === "3d" ? { dimension: game.dimension } : {},
      orientation: game.orientation === "landscape" ? "landscape" : "portrait",
      publishedAt: game.publishedAt
    };
  });
  return {
    format: "dsh-games-feed",
    version: 1,
    name: name2,
    author: owner,
    updatedAt: updatedAt || (/* @__PURE__ */ new Date()).toISOString(),
    games,
    wall: manifest.wall ? "wall/" : null
  };
}

// src/operations.ts
import { copyFile as copyFile2, mkdir as mkdir6, readFile as readFile9, rm as rm6, stat as stat4 } from "node:fs/promises";
import { join as join11 } from "node:path";

// src/wall.ts
import { lstat, mkdir as mkdir5, readdir as readdir5, readFile as readFile8 } from "node:fs/promises";
import { join as join10, relative as relative2 } from "node:path";

// src/client/shelf.ts
var SKIP = /* @__PURE__ */ new Set(["node_modules", "dist", "assets", "build", "out", "vendor", "target"]);
var IMAGE = /\.(png|jpe?g|webp|svg)$/iu;
var DEFAULTS = { maxDepth: 2, maxLists: 80, concurrency: 4 };
function joinPath(dir, name2) {
  return `${dir.replace(/[\\/]+$/u, "")}/${name2}`;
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
async function readJson2(read, path, signal) {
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
    readJson2(read, joinPath(project, "game.json"), signal),
    readJson2(read, joinPath(project, ".studio/state.json"), signal)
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

// src/wall.ts
var fsList = async (path) => {
  const entries = await readdir5(path, { withFileTypes: true });
  return { entries: entries.map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" })), truncated: false };
};
var fsRead = async (path) => readFile8(path, "utf8");
function listGames(root, signal = new AbortController().signal) {
  return scanShelf(fsList, fsRead, root, signal);
}
function describeProject(dir, signal = new AbortController().signal) {
  return describeGame(fsList, fsRead, dir, signal);
}
var MAX_WALL_BYTES = 64 * 1024 * 1024;
var COVER_WIDTH = 480;
var MAX_COVER_BYTES = 600 * 1024;
async function isPlainFile(path) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}
async function readCoverAsset(path) {
  if (!path || !await isPlainFile(path)) return void 0;
  const bytes = await readFile8(path);
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) {
    try {
      const small = encodePng(shrinkToWidth(decodePng(bytes), COVER_WIDTH));
      return { ext: "png", mime: "image/png", bytes: Buffer.from(small) };
    } catch {
      return void 0;
    }
  }
  if (bytes.byteLength > MAX_COVER_BYTES) return void 0;
  if (lower.endsWith(".svg")) return { ext: "svg", mime: "image/svg+xml", bytes };
  if (lower.endsWith(".webp")) return { ext: "webp", mime: "image/webp", bytes };
  if (/\.jpe?g$/u.test(lower)) return { ext: "jpg", mime: "image/jpeg", bytes };
  return void 0;
}
async function coverData(path) {
  const asset = await readCoverAsset(path);
  return asset ? `data:${asset.mime};base64,${asset.bytes.toString("base64")}` : void 0;
}
function slugOf(name2) {
  return name2.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "").toLowerCase() || "game-wall";
}
function scriptJson(value) {
  return JSON.stringify(value).replace(/</gu, "\\u003c").replace(/\u2028/gu, "\\u2028").replace(/\u2029/gu, "\\u2029");
}
function guessLang(games) {
  return games.some((game) => /[㐀-鿿]/u.test(game.title)) ? "zh" : "en";
}
async function exportWall(options) {
  const { root } = options;
  const signal = options.signal ?? new AbortController().signal;
  const scan = await listGames(root, signal);
  const byPath = new Map(scan.games.map((game) => [game.project, game]));
  const skipped = [];
  let chosen;
  if (options.projects && options.projects.length > 0) {
    chosen = [];
    for (const path of options.projects) {
      const dir2 = resolveInside(root, path);
      const game = byPath.get(dir2);
      if (game) chosen.push(game);
      else skipped.push({ path, reason: "not a game folder (needs game.json and .studio/)" });
    }
  } else chosen = scan.games;
  const runtimes = {};
  for (const id of RUNTIMES) {
    try {
      runtimes[id] = await runtimeTag(id);
    } catch {
    }
  }
  const usedRuntimes = /* @__PURE__ */ new Set();
  const entries = [];
  for (const game of chosen) {
    if (signal.aborted) throw new StudioError("Export was cancelled", "CANCELLED");
    const rel = relative2(root, game.project) || ".";
    const artifact = join10(game.project, "dist", "index.html");
    if (!await isPlainFile(artifact)) {
      skipped.push({ path: rel, reason: "not built yet" });
      continue;
    }
    let html = await readFile8(artifact, "utf8");
    for (const id of RUNTIMES) {
      const tag = runtimes[id];
      if (tag && html.includes(tag)) {
        html = html.split(tag).join(`<!--dsh-runtime:${id}-->`);
        usedRuntimes.add(id);
      }
    }
    entries.push({
      title: game.title,
      dimension: game.dimension ?? "",
      orientation: game.orientation,
      versions: game.versions,
      updatedAt: game.updatedAt,
      cover: await coverData(game.cover),
      html
    });
  }
  if (entries.length === 0) throw new StudioError("No built games to put on the wall", "NOTHING_TO_EXPORT");
  const lang = options.lang ?? guessLang(chosen);
  const data = {
    lang,
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    runtimes: Object.fromEntries([...usedRuntimes].map((id) => [id, runtimes[id]])),
    games: entries
  };
  const page = renderWallPage(lang, scriptJson(data));
  const bytes = Buffer.byteLength(page);
  if (bytes > MAX_WALL_BYTES) {
    throw new StudioError(`The wall would be ${(bytes / 1048576).toFixed(1)} MB; the limit is ${MAX_WALL_BYTES / 1048576} MB. Export fewer games.`, "TOO_LARGE");
  }
  const dir = join10(root, "export");
  await mkdir5(dir, { recursive: true });
  const file = join10(dir, `${slugOf(options.name ?? "game-wall")}.html`);
  await writeFileAtomic(file, page);
  return { file, bytes, games: entries.length, skipped };
}
var COPY = {
  zh: {
    title: "\u6E38\u620F\u5899",
    brand: "DSH STORE",
    search: "\u641C\u7D22\u6E38\u620F\u3001\u6D41\u6D3E\u6216\u6807\u7B7E...",
    spotBadge: "\u672C\u5468\u4E3B\u6253\u63A8\u8350 \xB7 FEATURED SPOTLIGHT",
    playNow: "\u7ACB\u5373\u7545\u73A9",
    freeTag: "\u514D\u8D39\u7545\u73A9",
    instantTag: "\u5373\u70B9\u5373\u73A9 \xB7 60 FPS",
    allOrient: "\u5168\u90E8\u89C6\u91CE",
    portrait: "\u7AD6\u5C4F\u7545\u73A9",
    landscape: "\u6A2A\u5C4F\u5BBD\u5E45",
    sortDef: "\u7EFC\u5408\u63A8\u8350",
    sort3d: "3D \u4F18\u5148",
    sortName: "\u540D\u79F0\u6392\u5E8F",
    sectionTitle: "\u7CBE\u9009\u6E38\u620F\u5E93 \xB7 STORE LIBRARY",
    emptyFilter: "\u6CA1\u6709\u627E\u5230\u5339\u914D\u5F53\u524D\u7B5B\u9009\u6761\u4EF6\u7684\u6E38\u620F\uFF0C\u8BD5\u8BD5\u5207\u6362\u6807\u7B7E\u6216\u6E05\u7A7A\u641C\u7D22\u3002",
    reload: "\u91CD\u5F00",
    fullscreen: "\u5168\u5C4F",
    count: "{n} \u6B3E",
    all: "\u5168\u90E8",
    made: "\u7528 DSH \u6E38\u620F\u5DE5\u574A\u505A\u7684 \xB7 \u5BFC\u51FA\u4E8E {date}",
    madeOnline: "\u7528 DSH \u6E38\u620F\u5DE5\u574A\u505A\u7684 \xB7 \u66F4\u65B0\u4E8E {date}",
    back: "\u2190 \u8FD4\u56DE\u6E38\u620F\u5899",
    versions: "{n} \u4E2A\u7248\u672C",
    hint: "Esc \u8FD4\u56DE"
  },
  en: {
    title: "Game wall",
    brand: "DSH STORE",
    search: "Search games, genres, or tags...",
    spotBadge: "FEATURED SPOTLIGHT",
    playNow: "Play Now",
    freeTag: "FREE TO PLAY",
    instantTag: "Instant Play \xB7 60 FPS",
    allOrient: "All Views",
    portrait: "Portrait",
    landscape: "Landscape",
    sortDef: "Featured",
    sort3d: "3D First",
    sortName: "Name A-Z",
    sectionTitle: "STORE LIBRARY \xB7 ALL GAMES",
    emptyFilter: "No games match the current filter. Try clearing your search or switching tabs.",
    reload: "Restart",
    fullscreen: "Fullscreen",
    count: "{n} games",
    all: "All",
    made: "Made with DSH Game Studio \xB7 exported {date}",
    madeOnline: "Made with DSH Game Studio \xB7 updated {date}",
    back: "\u2190 Back to the wall",
    versions: "{n} versions",
    hint: "Esc to go back"
  }
};
var OFFLINE_WALL_CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'none'",
  "form-action 'none'"
].join("; ");
var ONLINE_WALL_CSP = [
  "default-src 'none'",
  "img-src 'self' data: blob:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "frame-src 'self'",
  "form-action 'none'"
].join("; ");
function renderWallShell(lang, opts) {
  const copy = COPY[lang];
  const csp = opts.mode === "online" ? ONLINE_WALL_CSP : OFFLINE_WALL_CSP;
  const dataTag = opts.mode === "offline" ? `<script type="application/json" id="data">${opts.json}</script>
` : "";
  const bootScript = opts.mode === "offline" ? `init(JSON.parse($('data').textContent),C.made);` : `fetch(${JSON.stringify(opts.feedUrl)},{cache:'no-cache'}).then(function(r){if(!r.ok)throw r.status;return r.json();}).then(function(f){init({exportedAt:f.updatedAt||'',runtimes:{},games:(f.games||[]).map(function(g){var u=typeof g.url==='string'?g.url.replace(/^\\/+/,''):'',c=typeof g.cover==='string'&&g.cover?g.cover.replace(/^\\/+/,''):'',v=g&&g.publishedAt?String(g.publishedAt).replace(/[^0-9a-zA-Z]/g,'').slice(0,14):'',q=v?'?v='+v:'';return{slug:g.slug||'',title:g.title||g.slug||'',dimension:g.dimension||'',orientation:g.orientation||'portrait',versions:g.versions||0,updatedAt:g.publishedAt||'',url:u?'../'+u+(u.indexOf('?')<0?q:''):'',cover:c?'../'+c+(c.indexOf('?')<0?q:''):''};})},C.madeOnline);}).catch(function(){init({exportedAt:'',runtimes:{},games:[]},C.madeOnline);});`;
  const jsCopy = {
    title: copy.title,
    count: copy.count,
    all: copy.all,
    made: copy.made,
    madeOnline: copy.madeOnline,
    versions: copy.versions,
    playNow: copy.playNow,
    freeTag: copy.freeTag,
    allOrient: copy.allOrient,
    portrait: copy.portrait,
    landscape: copy.landscape,
    sortDef: copy.sortDef,
    sort3d: copy.sort3d,
    sortName: copy.sortName,
    emptyFilter: copy.emptyFilter
  };
  return `<!doctype html>
<html lang="${lang === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${copy.title}</title>
<style>
:root{color-scheme:dark;--fg:#f3f6fc;--m:#8d99ae;--c:#121826;--b:rgba(255,255,255,.08);--bd:1px solid var(--b);--g:#4ade80}
*{box-sizing:border-box}html,body{margin:0;min-height:100vh;background:radial-gradient(ellipse 90% 50% at 50% -10%,rgba(37,99,235,.22),transparent 75%),#080b12;color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif}
.topbar{background:rgba(8,11,18,.92);border-bottom:var(--bd)}
.topbar-in,.toolbar,#bar,.frow,.hprev-cap,.badges{display:flex;align-items:center;justify-content:space-between;gap:10px}
.topbar-in,.shell{max-width:1360px;margin:0 auto;padding:10px 20px}
.shell{padding:14px 20px 40px}
.bwrap,.fgroup,.chips,.htags,.trow,.hcta,.bleft,.bright,h1,.blogo,.spill,.pcta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.blogo{padding:4px 10px;border-radius:8px;background:#162032;border:1px solid rgba(255,255,255,.14);color:#f1f5f9;font-weight:800;font-size:12px;letter-spacing:.06em}
.blogo svg{width:14px;height:14px;fill:#38bdf8}.pcta svg{width:14px;height:14px;fill:currentColor}
h1{margin:0;font-size:19px;font-weight:800}
h1 small,.spill,.sbox input,.pcta,.chip,.subpill,.play-pill,.bbtn{border-radius:999px}
h1 small{font-size:12px;color:#cbd5e1;padding:2px 9px;background:var(--b)}
.made{margin:0;color:var(--m);font-size:12px}.made a{color:#93c5fd;text-decoration:none}
.sbox{position:relative;flex:1;max-width:250px;min-width:150px}
.sbox input{width:100%;padding:6px 12px 6px 30px;border:var(--bd);background:#0f172a;color:var(--fg);font:inherit;font-size:12.5px;outline:none}
.sbox svg{position:absolute;left:10px;top:50%;transform:translateY(-50%);width:13px;height:13px;fill:var(--m)}
.hero{display:grid;grid-template-columns:1fr 268px;gap:12px;margin-bottom:14px}
@media(max-width:900px){.hero,.hbody{grid-template-columns:1fr}}
.hstage{position:relative;border-radius:16px;overflow:hidden;background:#101726;border:var(--bd);box-shadow:0 14px 34px #0008;display:flex;min-height:212px}
.hbg,.hprev-bg,.h-th{background-size:cover;background-position:center 26%}
.hbg{position:absolute;inset:-20px;filter:blur(20px) brightness(.38)}
.hgrad,.hprev-bg,.tile .shot,.play-ov,#player{position:absolute;inset:0}
.hgrad{background:linear-gradient(90deg,#070a12f2,#070a12bd 55%,#070a1247),linear-gradient(0deg,#070a12e6,transparent 55%)}
.hbody{position:relative;z-index:2;display:grid;grid-template-columns:1.2fr .8fr;gap:16px;width:100%;padding:18px 22px;align-items:center}
.hinfo,.hero-list,.cap,.hprice{display:flex;flex-direction:column;gap:6px}
.hinfo{align-items:flex-start}
.spill{padding:3px 9px;background:#3b82f633;border:1px solid #60a5fa66;color:#93c5fd;font-size:10.5px;font-weight:700}
.sdot{width:6px;height:6px;border-radius:50%;background:#60a5fa}
.htitle{margin:0;font-size:24px;font-weight:800}
.htag{font-size:11px;font-weight:600;padding:2px 8px;border-radius:5px;background:var(--b);color:#e2e8f0}
.htag.rate{background:#4ade8024;color:#86efac}
.hdesc{margin:0;color:#cbd5e1;font-size:13px;max-width:500px}
.pcta{padding:8px 18px;border:0;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font:inherit;font-weight:700;cursor:pointer;box-shadow:0 6px 18px #2563eb7a}
.hprice{gap:1px;margin-left:4px}.hprice strong{font-size:11.5px;color:var(--g)}.hprice span{font-size:10.5px;color:var(--m)}
.hprev{position:relative;height:178px;border-radius:12px;overflow:hidden;border:var(--bd);background:#0b0f19;cursor:pointer}
.hprev-bg{transition:transform .3s}
.hprev:hover .hprev-bg,.tile:hover img{transform:scale(1.05)}
.hprev-cap{position:absolute;inset:auto 0 0 0;padding:16px 10px 7px;background:linear-gradient(0deg,#000d,transparent);font-size:11px}
.h-item{display:flex;align-items:center;gap:9px;padding:5px 8px;border-radius:10px;border:var(--bd);background:#121826bf;color:var(--fg);font:inherit;text-align:left;cursor:pointer;flex:1}
.h-item.on{background:linear-gradient(90deg,#2563eb47,#1e293be6);border-color:#60a5fa8c}
.h-th{width:38px;height:35px;border-radius:6px;background-color:#1e293b;flex:none}
.h-txt{min-width:0;flex:1}.h-t,.name,.desc-l,.meta,#bar strong,.h-s{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-t{font-weight:700;font-size:12.5px}.h-s{font-size:10.5px;color:var(--m)}
.toolbar{margin:0 0 11px;flex-wrap:wrap;padding:7px 11px;border-radius:11px;background:#121826b3;border:var(--bd)}
.chip,.subpill,.bbtn{font:inherit;font-size:12px;border:var(--bd);padding:4px 12px;background:#1e293bb3;color:#cbd5e1;cursor:pointer}
.chip[aria-pressed="true"]{background:#f8fafc;color:#090d16;border-color:#f8fafc;font-weight:700}
.div{width:1px;height:16px;background:var(--b)}
.subpill{font-size:11.5px;padding:3px 10px;background:#0f172a99;color:var(--m)}
.subpill.on{background:#3b82f633;color:#93c5fd;border-color:#60a5fa73;font-weight:600}
.sec-bar{margin:0 0 9px;font-size:11.5px;font-weight:700;letter-spacing:.06em;color:#94a3b8}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(228px,1fr));gap:14px}
.tile{position:relative;display:flex;flex-direction:column;border:var(--bd);padding:0;border-radius:13px;overflow:hidden;cursor:pointer;background:var(--c);color:#fff;font:inherit;text-align:left;transition:transform .18s,border-color .18s;box-shadow:0 7px 18px #0005}
.tile:hover,.tile:focus-visible{transform:translateY(-3px);border-color:#60a5faa6;outline:none;background:#182135}
.media{position:relative;width:100%;aspect-ratio:16/10;overflow:hidden;background:radial-gradient(circle at 50% 35%,#27324a,#0f1523 80%)}
.tile .shot{width:100%;height:100%;object-fit:cover;object-position:center 26%;transition:transform .28s}
.tile .art{position:absolute;inset:10% 14%;width:72%;height:80%;object-fit:contain;transition:transform .28s}
.badges{position:absolute;top:7px;left:7px;right:7px;pointer-events:none;z-index:2}
.b-dim,.b-ori,.tpill,.ppill{font-size:10px;padding:2px 6px;border-radius:4px}
.b-dim{font-weight:800;background:#1e293be6;color:#e2e8f0}
.b-dim.d3{background:#0369a1e6;color:#e0f2fe}
.b-ori{font-weight:600;background:#0f172ad1;color:#cbd5e1}
.play-ov{background:linear-gradient(0deg,#080c16cc,transparent 65%);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .18s;z-index:1}
.tile:hover .play-ov{opacity:1}
.play-pill{padding:5px 13px;background:#2563ebf2;color:#fff;font-size:11.5px;font-weight:700}
.cap{padding:10px 11px 11px;flex:1;justify-content:space-between;gap:4px}
.name{font-weight:700;font-size:14.5px;color:#f8fafc}.desc-l{font-size:11.5px;color:#94a3b8}
.tpill{background:var(--b);color:#cbd5e1}
.frow{margin-top:3px;padding-top:6px;border-top:var(--bd)}.meta{font-size:11px;color:var(--m)}
.ppill{font-weight:700;color:var(--g);background:#4ade801f}
.empty{grid-column:1/-1;text-align:center;padding:32px;color:var(--m);border-radius:12px;border:1px dashed var(--b)}
#player{position:fixed;background:#05070c;opacity:0;pointer-events:none;z-index:20}#player.open{opacity:1;pointer-events:auto}
#player iframe{position:absolute;top:42px;left:0;width:100%;height:calc(100% - 42px);border:0;background:#000}
#bar{position:absolute;top:0;left:0;right:0;height:42px;padding:0 12px;background:#0c101a;border-bottom:var(--bd);z-index:2}
#player.fs iframe{top:0;height:100%}#player.fs #bar{background:none;border:0;pointer-events:none}#player.fs #playing,#player.fs #reload-btn{display:none}#player.fs .bbtn{pointer-events:auto;background:#0c101acc}
#back small{opacity:.7;margin-left:5px;font-weight:400}
</style></head><body>
<header class="topbar"><div class="topbar-in">
<div class="bwrap"><span class="blogo"><svg viewBox="0 0 24 24"><path d="M6 9h2v2h2v2H8v2H6v-2H4v-2h2V9zm10.5 2.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3 3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM7.5 5h9A5.5 5.5 0 0 1 22 10.5c0 2.7-.8 6.4-2.1 8.1-.8 1-2.2 1.1-3.2.2l-2.1-1.8H9.4l-2.1 1.8c-1 .9-2.4.8-3.2-.2C2.8 16.9 2 13.2 2 10.5A5.5 5.5 0 0 1 7.5 5z"/></svg>${copy.brand}</span><h1>${copy.title} <small id="count"></small></h1><p class="made" id="made"></p></div>
<div class="sbox"><svg viewBox="0 0 24 24"><path d="M10.5 3a7.5 7.5 0 0 1 5.96 12.04l4.25 4.25a1 1 0 0 1-1.42 1.42l-4.25-4.25A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z"/></svg><input id="search" type="search" placeholder="${copy.search}" autocomplete="off"></div>
</div></header>
<div class="shell">
<section class="hero" id="hero" style="display:none"><div class="hstage"><div class="hbg" id="hero-bg"></div><div class="hgrad"></div><div class="hbody"><div class="hinfo"><span class="spill"><span class="sdot"></span>${copy.spotBadge}</span><h2 class="htitle" id="hero-title"></h2><div class="htags" id="hero-tags"></div><p class="hdesc" id="hero-desc"></p><div class="hcta"><button type="button" class="pcta" id="hero-play"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>${copy.playNow}</button><div class="hprice"><strong>${copy.freeTag}</strong><span>${copy.instantTag}</span></div></div></div><div class="hprev" id="hero-prev"><div class="hprev-bg" id="hero-shot"></div><div class="hprev-cap"><span id="hero-meta"></span><span>\u25B6 ${copy.playNow}</span></div></div></div></div><div class="hero-list" id="hero-list"></div></section>
<div class="toolbar"><div class="fgroup"><div class="chips" id="chips"></div><span class="div"></span><div class="chips" id="orient-filters"></div></div><div class="chips" id="sort-bar"></div></div>
<div class="sec-bar">${copy.sectionTitle}</div>
<main id="wall"></main>
</div>
<div id="player" role="dialog" aria-modal="true"><div id="bar"><div class="bleft"><button id="back" class="bbtn" type="button">${copy.back}<small>${copy.hint}</small></button><strong id="playing"></strong></div><div class="bright"><button id="reload-btn" class="bbtn" type="button">\u21BB ${copy.reload}</button><button id="fs-btn" class="bbtn" type="button">\u26F6 ${copy.fullscreen}</button></div></div></div>
${dataTag}<script>
(function(){
var C=${JSON.stringify(jsCopy)},CAT={
'gem-blast':'\u4F11\u95F2\u4E09\u6D88\xB7\u8FDE\u9501\u7206\u70B8\xB74\u5927\u5173\u5361|\u8E0F\u5165\u661F\u754C\u79D8\u5883\uFF0C\u89E6\u53D1\u6FC0\u5149\u4E0E\u70AB\u5F69\u70B8\u5F39\u51B2\u51FB\u72C2\u70ED\u8FDE\u6D88\uFF01|99%',
'fox-adventure':'\u6A2A\u7248\u5E73\u53F0\xB7\u52A8\u4F5C\u8DD1\u9177\xB74\u5927\u7AE0\u8282|\u64CD\u63A7\u5C0F\u72D0\u72F8\u7A7F\u8D8A\u6797\u95F4\u4E0E\u661F\u7A7A\u9057\u8FF9\uFF0C\u4E8C\u6BB5\u8DF3\u6536\u96C6\u677E\u679C\uFF01|98%',
'kitchen-cat-fish':'\u6F5C\u884C\u8857\u673A\xB7\u8DA3\u5473\u8EB2\u907F\xB73\u9636\u6311\u6218|\u5316\u8EAB\u6A58\u732B\u6F5C\u5165\u6DF1\u591C\u53A8\u623F\uFF0C\u7EB8\u7BB1\u9690\u8EAB\u98DE\u6251\u5077\u8D70\u91D1\u67AA\u9C7C\uFF01|97%',
'penguin-berg':'3D \u4F53\u7D20\xB7\u51B0\u5DDD\u751F\u5B58\xB7\u7279\u6280\u6ED1\u94F2|\u5728 3D \u6D6E\u51B0\u4E0E\u6781\u5149\u51B0\u7A9F\u6ED1\u94F2\u7A7F\u68AD\uFF0C\u51B0\u9707\u6CE2\u9707\u9000\u6D77\u8C79\uFF01|97%',
'red-panda-bamboo':'3D \u4F53\u7D20\xB7\u7AF9\u6797\u79D8\u5883\xB7\u65CB\u98CE\u7279\u6280|\u6DF1\u5165\u6668\u96FE\u4E0E\u8424\u706B\u7AF9\u6797\uFF0C\u7FFB\u6EDA\u907F\u5F00\u91CE\u732A\u6536\u96C6\u91D1\u7389\u51AC\u7B0B\uFF01|98%',
'hoop-rush':'\u8857\u673A\u4F53\u80B2\xB7\u7269\u7406\u6295\u7BEE\xB73\u8F6E\u8D5B\u5236|60\u79D2\u6781\u9650\u8857\u7403\u6311\u6218\uFF01\u7A7A\u5FC3\u8FDE\u4E2D\u89E6\u53D1\u5F00\u706B\u4E0E\u53CC\u500D\u5F69\u7403\uFF01|96%',
'slime-king-cards':'\u5361\u724C\u6784\u7B51\xB7\u56DE\u5408\u7B56\u7565\xB73\u9636\u9996\u9886|\u7EC4\u5EFA\u5251\u58EB\u724C\u7EC4\uFF0C\u5207\u6362\u4E09\u59FF\u6001\u642D\u914D\u5723\u7269\u8BA8\u4F10\u53F2\u83B1\u59C6\u738B\uFF01|99%',
'apex-rush':'\u4FEF\u89C6\u7ADE\u901F\xB7\u6781\u9650\u6F02\u79FB\xB7\u6C2E\u6C14\u52A0\u901F|\u5728\u843D\u65E5\u6D77\u6E7E\u8D5B\u9053\u8D34\u5F2F\u6F02\u79FB\uFF0C\u96C6\u6C14\u91CA\u653E\u6C2E\u6C14\u72C2\u98D9\u593A\u51A0\uFF01|98%',
'slime-gate-defense':'\u7B56\u7565\u5854\u9632\xB7\u82F1\u96C4\u6280\u80FD\xB710\u6CE2\u5B88\u57CE|\u90E8\u7F72\u4E09\u7CFB\u9632\u5FA1\u5854\uFF0C\u53EC\u5524\u5168\u5C4F\u7CBE\u7075\u7BAD\u96E8\u62B5\u5FA1\u53F2\u83B1\u59C6\u5927\u519B\uFF01|98%',
'dino-volcano-eggs':'3D \u4F53\u7D20\xB7\u706B\u5C71\u5386\u9669\xB7\u9707\u5730\u6012\u543C|\u64CD\u63A7\u5C0F\u6050\u9F99\u5728 3D \u706B\u5C71\u5C9B\u51B2\u523A\u907F\u77F3\uFF0C\u62A2\u6551\u91D1\u6050\u9F99\u86CB\uFF01|97%'
};
function $(id){return document.getElementById(id);}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e;}
function ap(p,c){p.appendChild(c);return c;}
var wall=$('wall'),chips=$('chips'),player=$('player'),ob=$('orient-filters'),sbar=$('sort-bar'),si=$('search'),hs=$('hero'),hl=$('hero-list');
var data={exportedAt:'',runtimes:{},games:[]},flt='all',of='all',sb='def',q='',frame=null,ci=-1,hi=0,ht=null;
function fill(t,n){return t.replace('{n}',String(n)).replace('{date}',n);}
function info(g){
var raw=CAT[g.slug||''];
if(!raw)for(var k in CAT)if((g.title||'').indexOf(CAT[k].slice(0,2))!==-1){raw=CAT[k];break;}
if(raw){var p=raw.split('|');return{tags:p[0].split('\xB7'),desc:p[1],rate:p[2]+' \u597D\u8BC4'};}
var d3=g.dimension==='3d';
return{tags:[d3?'3D \u7ACB\u4F53':'2D \u8857\u673A',g.orientation==='landscape'?C.landscape:C.portrait],desc:(d3?'\u6C89\u6D78\u5F0F 3D \u4E92\u52A8\u4E16\u754C\uFF0C':'\u723D\u5FEB 2D \u8857\u673A\u95EF\u5173\uFF0C')+'\u652F\u6301\u952E\u9F20\u4E0E\u89E6\u63A7\u5373\u70B9\u5373\u73A9\u3002',rate:'96% \u597D\u8BC4'};
}
function rChips(){
var c={all:data.games.length,'2d':0,'3d':0};data.games.forEach(function(g){if(c[g.dimension]!==undefined)c[g.dimension]++;});
chips.innerHTML='';
[['all',C.all],['2d','2D'],['3d','3D']].forEach(function(p){
if(p[0]!=='all'&&!c[p[0]])return;
var b=ap(chips,el('button','chip',p[1]+' '+c[p[0]]));b.type='button';b.setAttribute('aria-pressed',String(flt===p[0]));
b.onclick=function(){flt=p[0];rChips();rWall();};
});
ob.innerHTML='';
[['all',C.allOrient],['portrait','\u{1F4F1} '+C.portrait],['landscape','\u{1F5A5}\uFE0F '+C.landscape]].forEach(function(p){
var b=ap(ob,el('button','subpill'+(of===p[0]?' on':''),p[1]));b.type='button';
b.onclick=function(){of=p[0];rChips();rWall();};
});
sbar.innerHTML='';
[['def',C.sortDef],['3d',C.sort3d],['name',C.sortName]].forEach(function(p){
var b=ap(sbar,el('button','subpill'+(sb===p[0]?' on':''),p[1]));b.type='button';
b.onclick=function(){sb=p[0];rChips();rWall();};
});
}
function rHero(){
if(!data.games.length){hs.style.display='none';return;}
hs.style.display='';
var n=Math.min(5,data.games.length);if(hi>=n)hi=0;
var g=data.games[hi],inf=info(g),bg=g.cover?'url("'+g.cover.replace(/"/g,'%22')+'")':'none';
$('hero-title').textContent=g.title;$('hero-desc').textContent=inf.desc;
$('hero-bg').style.backgroundImage=$('hero-shot').style.backgroundImage=bg;
$('hero-meta').textContent=[(g.dimension||'2d').toUpperCase(),g.orientation==='landscape'?C.landscape:C.portrait].join(' \xB7 ');
var tg=$('hero-tags');tg.innerHTML='';ap(tg,el('span','htag rate','\u2605 '+inf.rate));
inf.tags.forEach(function(t){ap(tg,el('span','htag',t));});
$('hero-play').onclick=$('hero-prev').onclick=function(){play(hi);};
hl.innerHTML='';
for(var i=0;i<n;i++)(function(idx){
var ig=data.games[idx],ii=info(ig),btn=ap(hl,el('button','h-item'+(idx===hi?' on':''))),th=ap(btn,el('span','h-th')),tx=ap(btn,el('span','h-txt'));btn.type='button';
if(ig.cover)th.style.backgroundImage='url("'+ig.cover.replace(/"/g,'%22')+'")';
ap(tx,el('span','h-t',ig.title));ap(tx,el('span','h-s',ii.tags.slice(0,2).join(' \xB7 ')));
btn.onclick=function(){if(hi===idx)play(idx);else{hi=idx;rHero();}};
})(i);
}
function rWall(){
wall.innerHTML='';var shown=0;
var items=data.games.map(function(g,i){return{g:g,i:i,inf:info(g)};}).filter(function(it){
return(flt==='all'||it.g.dimension===flt)&&(of==='all'||(it.g.orientation||'portrait')===of)&&(!q||(it.g.title+' '+it.inf.tags.join(' ')+' '+it.inf.desc).toLowerCase().indexOf(q)!==-1);
});
if(sb==='3d')items.sort(function(a,b){return(b.g.dimension==='3d'?1:0)-(a.g.dimension==='3d'?1:0)||a.i-b.i;});
else if(sb==='name')items.sort(function(a,b){return a.g.title.localeCompare(b.g.title,'zh-CN');});
items.forEach(function(it){
var g=it.g,i=it.i,inf=it.inf,shot=g.cover&&(g.cover.indexOf('data:image/jpeg')===0||/\\.jpe?g(\\?|$)/i.test(g.cover));shown++;
var t=ap(wall,el('button','tile'+(shot?'':' art-bg'))),m=ap(t,el('span','media')),bd=el('span','badges'),ov=el('span','play-ov'),cap=ap(t,el('span','cap')),top=ap(cap,el('span')),trow=el('span','trow'),foot=ap(cap,el('span','frow'));
t.type='button';t.title=g.title;
if(g.cover){var img=ap(m,el('img',shot?'shot':'art'));img.src=g.cover;img.alt='';img.onerror=function(){img.style.display='none';};}
ap(bd,el('span','b-dim '+(g.dimension==='3d'?'d3':'d2'),g.dimension?g.dimension.toUpperCase():'GAME'));
ap(bd,el('span','b-ori',g.orientation==='landscape'?C.landscape:C.portrait));ap(m,bd);
ap(ov,el('span','play-pill','\u25B6 '+C.playNow));ap(m,ov);
inf.tags.slice(0,3).forEach(function(tg){ap(trow,el('span','tpill',tg));});
ap(top,el('span','name',g.title));ap(top,el('span','desc-l',inf.desc));ap(top,trow);
ap(foot,el('span','meta',[g.dimension?g.dimension.toUpperCase():'',g.versions>0?fill(C.versions,g.versions):inf.rate].filter(Boolean).join(' \xB7 ')));
ap(foot,el('span','ppill',C.freeTag));
t.onclick=function(){play(i);};
});
if(!shown&&data.games.length)ap(wall,el('div','empty',C.emptyFilter));
$('count').textContent=fill(C.count,shown);
}
function play(i){
var g=data.games[i];if(!g)return;
if(document.activeElement&&document.activeElement.blur)document.activeElement.blur();
ci=i;close();
frame=el('iframe');frame.setAttribute('allow','fullscreen; gamepad; autoplay');frame.title=g.title;
if(g.url){frame.setAttribute('sandbox','allow-scripts allow-pointer-lock');frame.src=g.url;}
else{
frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-pointer-lock');
frame.srcdoc=(g.html||'').replace(/<!--dsh-runtime:([a-z0-9]+)-->/g,function(all,id){return data.runtimes[id]||all;});
}
frame.onload=function(){
player.classList.add('open');frame.focus();
try{frame.contentWindow.addEventListener('keydown',function(e){if(e.key==='Escape')close();});}catch(e){}
try{frame.contentWindow.focus();}catch(e){}
};
ap(player,frame);document.title=g.title;$('playing').textContent=g.title;
}
function close(){
if(frame){frame.remove();frame=null;}
player.classList.remove('open','fs');document.title=C.title;
}
function init(next,tpl){
data=next;
var m=$('made');m.innerHTML='';ap(m,document.createTextNode(fill(tpl,(data.exportedAt||'').slice(0,10))+' \xB7 '));
var a=ap(m,el('a','','github.com/czm233/czm-dsh-game-studio'));a.href='https://github.com/czm233/czm-dsh-game-studio';a.target='_blank';a.rel='noopener';
rHero();rChips();rWall();
if(ht)clearInterval(ht);
if(data.games.length>1)ht=setInterval(function(){if(!player.classList.contains('open')){hi=(hi+1)%Math.min(5,data.games.length);rHero();}},6000);
}
si.oninput=function(){q=(si.value||'').trim().toLowerCase();rWall();};
$('back').onclick=close;
$('reload-btn').onclick=function(){if(ci>=0)play(ci);};
$('fs-btn').onclick=function(){if(player.requestFullscreen){if(!document.fullscreenElement)player.requestFullscreen().catch(function(){player.classList.toggle('fs');});else document.exitFullscreen();}else player.classList.toggle('fs');};
document.addEventListener('keydown',function(e){if(e.key==='Escape')close();});
window.addEventListener('message',function(e){if(frame&&e.source===frame.contentWindow&&e.data&&e.data.type==='dsh-wall-escape')close();});
${bootScript}
})();
</script>
</body></html>
`.replace(/\n+/g, "\n");
}
function renderWallPage(lang, json) {
  return renderWallShell(lang, { mode: "offline", json });
}
function renderOnlineWallPage(lang, feedUrl = "../games.json") {
  return renderWallShell(lang, { mode: "online", feedUrl });
}

// src/operations.ts
async function restoreProjectVersion(dir, version) {
  const restored = await withProjectLock(dir, () => restoreFiles(dir, version));
  const build = await buildProject(dir, `Back to version ${restored.number}`);
  await writeState(dir, build);
  return { restored: restored.number, note: restored.note, buildId: build.buildId };
}
async function shareProjectGame(dir, minutes, scope = "lan", options = {}) {
  const info = await startShare(dir, minutes, {
    scope,
    cloudflaredPath: options.cloudflaredPath,
    signal: options.signal,
    onStopped: () => {
      void writeState(dir).catch(() => void 0);
    }
  });
  await writeState(dir);
  return { url: info.url, expiresAt: info.expiresAt, scope: info.scope };
}
async function exportProjectHtml(dir, fileName) {
  const manifest = await loadManifest(dir);
  const build = await buildProject(dir, "Exported");
  await writeState(dir, build);
  const slug = (fileName ?? manifest.title).normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "").toLowerCase() || "game";
  const target = join11(paths.exportDir(dir), `${slug}.html`);
  await mkdir6(paths.exportDir(dir), { recursive: true });
  await copyFile2(build.artifact, target);
  return { file: target, bytes: (await stat4(target)).size, buildId: build.buildId };
}
async function publishProjectToPages(opts) {
  const {
    cwd,
    dir,
    wall = false,
    projects,
    remove = false,
    lang,
    ghPath,
    githubRepo,
    pagesTimeoutMs,
    onApprove,
    signal
  } = opts;
  const gh = requireGh(ghPath);
  const owner = await ghLogin(gh);
  const repo = (githubRepo ?? DEFAULT_GITHUB_REPO).trim() || DEFAULT_GITHUB_REPO;
  let titleEn = "Game wall";
  let titleZh = "\u6E38\u620F\u5899";
  let artifactBytes;
  let buildId = "";
  let singleProjectInfo;
  let singleCoverAsset;
  const wallBuiltGames = [];
  if (wall) {
    if (!remove) {
      const scan = await listGames(cwd, signal);
      const byPath = new Map(scan.games.map((game) => [game.project, game]));
      let chosen;
      if (projects && projects.length > 0) {
        chosen = [];
        for (const path of projects) {
          const resolved2 = resolveInside(cwd, path);
          const game = byPath.get(resolved2);
          if (game) chosen.push(game);
        }
      } else {
        chosen = scan.games;
      }
      for (const game of chosen) {
        const artifact = paths.artifact(game.project);
        if (!await isPlainFile(artifact)) continue;
        const bytes = await readFile9(artifact);
        wallBuiltGames.push({
          game,
          artifactBytes: bytes,
          buildId: sha256(bytes).slice(0, 12),
          source: projectSourceId(game.project)
        });
      }
      if (wallBuiltGames.length === 0) {
        throw new StudioError("No built games to put on the wall", "NOTHING_TO_EXPORT");
      }
    }
  } else {
    if (!dir) throw new StudioError("path is required unless wall is true.", "BAD_PATH");
    const manifest = await loadManifest(dir);
    titleEn = manifest.title;
    titleZh = manifest.title;
    if (!remove) {
      try {
        artifactBytes = await readFile9(paths.artifact(dir));
      } catch {
        throw new StudioError("Build the game with game_studio_build before publishing it.", "NO_BUILD");
      }
      buildId = sha256(artifactBytes).slice(0, 12);
      singleProjectInfo = await describeProject(dir, signal);
      singleCoverAsset = await readCoverAsset(singleProjectInfo.cover);
    }
  }
  const repoInfo = await repoExists(gh, owner, repo, signal);
  const { exists: exists2 } = repoInfo;
  let branch = repoInfo.defaultBranch;
  let repoManifest = exists2 ? await loadRepoManifest(gh, owner, repo, branch, signal) : emptyRepoManifest();
  const wallPlan = [];
  if (wall && !remove) {
    const plannedGames = { ...repoManifest.games };
    for (const item of wallBuiltGames) {
      const slug2 = pickGameSlug(item.game.project, plannedGames);
      const existing = plannedGames[slug2];
      const hadExisting = existing !== void 0;
      const needsUpload = !existing || existing.buildId !== item.buildId;
      plannedGames[slug2] = existing ?? {
        title: item.game.title,
        source: item.source,
        publishedAt: "",
        buildId: item.buildId
      };
      wallPlan.push({ ...item, slug: slug2, hadExisting, needsUpload });
    }
  }
  if (onApprove !== void 0) {
    const toUpload = wallPlan.filter((item) => item.needsUpload);
    const listEn = toUpload.map((item) => `"${item.game.title}"`).join(", ");
    const listZh = toUpload.map((item) => `\u300A${item.game.title}\u300B`).join("\u3001");
    const notice = remove ? {
      en: `Remove "${titleEn}" from ${owner}/${repo}; its GitHub Pages link will stop working.`,
      zh: `\u4ECE ${owner}/${repo} \u5220\u9664\u300A${titleZh}\u300B\uFF0C\u5B83\u7684 GitHub Pages \u94FE\u63A5\u5C06\u5931\u6548\u3002`
    } : wall ? {
      en: `Publish "${titleEn}" to GitHub Pages` + (toUpload.length > 0 ? ` (along with ${listEn})` : "") + `: uploads to your public repository ${owner}/${repo}, where anyone can open and view the game files, and the link stays live until you remove it.` + (!exists2 ? ` Will first create a new public repository ${owner}/${repo} under your GitHub account.` : ""),
      zh: `\u628A\u300A${titleZh}\u300B` + (toUpload.length > 0 ? `\uFF08\u8FDE\u540C${listZh}\uFF09` : "") + `\u53D1\u5E03\u5230 GitHub Pages\uFF1A\u4E0A\u4F20\u5230\u4F60\u7684\u516C\u5F00\u4ED3\u5E93 ${owner}/${repo}\uFF0C\u4EFB\u4F55\u4EBA\u90FD\u80FD\u6253\u5F00\u548C\u67E5\u770B\u6E38\u620F\u6587\u4EF6\uFF0C\u94FE\u63A5\u957F\u671F\u6709\u6548\uFF0C\u76F4\u5230\u4F60\u5220\u9664\u3002` + (!exists2 ? `\u4F1A\u5148\u5728\u4F60\u7684 GitHub \u8D26\u53F7\u4E0B\u65B0\u5EFA\u516C\u5F00\u4ED3\u5E93 ${owner}/${repo}\u3002` : "")
    } : {
      en: `Publish "${titleEn}" to GitHub Pages: uploads to your public repository ${owner}/${repo}, where anyone can open and view the game files, and the link stays live until you remove it.` + (!exists2 ? ` Will first create a new public repository ${owner}/${repo} under your GitHub account.` : ""),
      zh: `\u628A\u300A${titleZh}\u300B\u53D1\u5E03\u5230 GitHub Pages\uFF1A\u4E0A\u4F20\u5230\u4F60\u7684\u516C\u5F00\u4ED3\u5E93 ${owner}/${repo}\uFF0C\u4EFB\u4F55\u4EBA\u90FD\u80FD\u6253\u5F00\u548C\u67E5\u770B\u6E38\u620F\u6587\u4EF6\uFF0C\u94FE\u63A5\u957F\u671F\u6709\u6548\uFF0C\u76F4\u5230\u4F60\u5220\u9664\u3002` + (!exists2 ? `\u4F1A\u5148\u5728\u4F60\u7684 GitHub \u8D26\u53F7\u4E0B\u65B0\u5EFA\u516C\u5F00\u4ED3\u5E93 ${owner}/${repo}\u3002` : "")
    };
    await onApprove(notice);
  }
  if (!exists2) {
    if (remove) {
      if (!wall && dir) await rm6(paths.published(dir), { force: true }).catch(() => void 0);
      throw new StudioError(
        wall ? `The game wall is not published in ${owner}/${repo} (\u6E38\u620F\u5899\u6CA1\u6709\u53D1\u5E03\u5728 ${owner}/${repo}).` : `This game is not published in ${owner}/${repo} (\u8FD9\u4E2A\u6E38\u620F\u6CA1\u6709\u53D1\u5E03\u5728 ${owner}/${repo}).`,
        "NOT_PUBLISHED"
      );
    }
    const created = await createRepo(gh, repo, signal);
    branch = created.defaultBranch;
    repoManifest = emptyRepoManifest();
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let slug;
  let commit;
  if (wall) {
    slug = "wall";
    if (remove) {
      if (!repoManifest.wall) {
        throw new StudioError(`The game wall is not published in ${owner}/${repo} (\u6E38\u620F\u5899\u6CA1\u6709\u53D1\u5E03\u5728 ${owner}/${repo}).`, "NOT_PUBLISHED");
      }
      repoManifest.wall = null;
      const pageLang = guessDirectoryLang(repoManifest, lang);
      const indexHtml = renderDirectoryPage(repoManifest, pageLang);
      const gamesFeed = renderGamesFeed(repoManifest, owner, pageLang);
      ({ commit } = await publishFiles({
        gh,
        owner,
        repo,
        branch,
        files: [
          { path: ".nojekyll", content: Buffer.alloc(0) },
          { path: REPO_MARKER_FILE, content: Buffer.from(`${JSON.stringify(repoManifest, void 0, 2)}
`, "utf8") },
          { path: GAMES_FEED_FILE, content: Buffer.from(`${JSON.stringify(gamesFeed, void 0, 2)}
`, "utf8") },
          { path: "index.html", content: Buffer.from(indexHtml, "utf8") }
        ],
        remove: ["wall"],
        message: "Remove game wall",
        signal
      }));
    } else {
      const gameFiles = [];
      const removePrefixes = [];
      for (const item of wallPlan) {
        const existing = repoManifest.games[item.slug];
        const coverAsset = item.needsUpload || !existing?.cover ? await readCoverAsset(item.game.cover) : void 0;
        const coverPath = coverAsset ? `${item.slug}/cover.${coverAsset.ext}` : existing?.cover ?? null;
        if (item.needsUpload) {
          gameFiles.push({ path: `${item.slug}/index.html`, content: item.artifactBytes });
          if (coverAsset) {
            gameFiles.push({ path: `${item.slug}/cover.${coverAsset.ext}`, content: coverAsset.bytes });
          }
          if (item.hadExisting) {
            removePrefixes.push(item.slug);
          }
        } else if (coverAsset && !existing?.cover) {
          gameFiles.push({ path: `${item.slug}/cover.${coverAsset.ext}`, content: coverAsset.bytes });
        }
        repoManifest.games[item.slug] = {
          title: item.game.title,
          source: item.source,
          publishedAt: item.needsUpload ? now : existing?.publishedAt ?? now,
          buildId: item.buildId,
          ...item.game.dimension ? { dimension: item.game.dimension } : {},
          orientation: item.game.orientation,
          cover: coverPath
        };
      }
      repoManifest.wall = { publishedAt: now, games: Object.keys(repoManifest.games).length };
      const pageLang = guessDirectoryLang(repoManifest, lang);
      const indexHtml = renderDirectoryPage(repoManifest, pageLang);
      const gamesFeed = renderGamesFeed(repoManifest, owner, pageLang);
      const wallHtml = renderOnlineWallPage(pageLang);
      ({ commit } = await publishFiles({
        gh,
        owner,
        repo,
        branch,
        retryInitialRef: !exists2,
        files: [
          { path: ".nojekyll", content: Buffer.alloc(0) },
          { path: REPO_MARKER_FILE, content: Buffer.from(`${JSON.stringify(repoManifest, void 0, 2)}
`, "utf8") },
          { path: GAMES_FEED_FILE, content: Buffer.from(`${JSON.stringify(gamesFeed, void 0, 2)}
`, "utf8") },
          { path: "index.html", content: Buffer.from(indexHtml, "utf8") },
          { path: "wall/index.html", content: Buffer.from(wallHtml, "utf8") },
          ...gameFiles
        ],
        ...removePrefixes.length > 0 ? { remove: removePrefixes } : {},
        message: "Publish game wall",
        signal
      }));
    }
  } else {
    const source = projectSourceId(dir);
    if (remove) {
      const matched = Object.entries(repoManifest.games).find(([, g]) => g.source === source)?.[0];
      if (!matched) {
        await rm6(paths.published(dir), { force: true }).catch(() => void 0);
        throw new StudioError(`This game is not published in ${owner}/${repo} (\u8FD9\u4E2A\u6E38\u620F\u6CA1\u6709\u53D1\u5E03\u5728 ${owner}/${repo}).`, "NOT_PUBLISHED");
      }
      slug = matched;
      delete repoManifest.games[slug];
      if (repoManifest.wall) {
        repoManifest.wall = { ...repoManifest.wall, games: Object.keys(repoManifest.games).length };
      }
      const pageLang = guessDirectoryLang(repoManifest, lang);
      const indexHtml = renderDirectoryPage(repoManifest, pageLang);
      const gamesFeed = renderGamesFeed(repoManifest, owner, pageLang);
      ({ commit } = await publishFiles({
        gh,
        owner,
        repo,
        branch,
        files: [
          { path: ".nojekyll", content: Buffer.alloc(0) },
          { path: REPO_MARKER_FILE, content: Buffer.from(`${JSON.stringify(repoManifest, void 0, 2)}
`, "utf8") },
          { path: GAMES_FEED_FILE, content: Buffer.from(`${JSON.stringify(gamesFeed, void 0, 2)}
`, "utf8") },
          { path: "index.html", content: Buffer.from(indexHtml, "utf8") }
        ],
        remove: [slug],
        message: `Remove ${titleEn}`,
        signal
      }));
      await rm6(paths.published(dir), { force: true }).catch(() => void 0);
    } else {
      slug = pickGameSlug(dir, repoManifest.games);
      const hadExisting = repoManifest.games[slug] !== void 0;
      const coverPath = singleCoverAsset ? `${slug}/cover.${singleCoverAsset.ext}` : null;
      repoManifest.games[slug] = {
        title: titleEn,
        source,
        publishedAt: now,
        buildId,
        ...singleProjectInfo?.dimension ? { dimension: singleProjectInfo.dimension } : {},
        orientation: singleProjectInfo?.orientation ?? "portrait",
        cover: coverPath
      };
      if (repoManifest.wall) {
        repoManifest.wall = { ...repoManifest.wall, games: Object.keys(repoManifest.games).length };
      }
      const pageLang = lang ?? (/[\u3400-\u9fff]/u.test(titleEn) ? "zh" : guessDirectoryLang(repoManifest));
      const indexHtml = renderDirectoryPage(repoManifest, pageLang);
      const gamesFeed = renderGamesFeed(repoManifest, owner, pageLang);
      ({ commit } = await publishFiles({
        gh,
        owner,
        repo,
        branch,
        retryInitialRef: !exists2,
        files: [
          { path: ".nojekyll", content: Buffer.alloc(0) },
          { path: REPO_MARKER_FILE, content: Buffer.from(`${JSON.stringify(repoManifest, void 0, 2)}
`, "utf8") },
          { path: GAMES_FEED_FILE, content: Buffer.from(`${JSON.stringify(gamesFeed, void 0, 2)}
`, "utf8") },
          { path: "index.html", content: Buffer.from(indexHtml, "utf8") },
          { path: `${slug}/index.html`, content: artifactBytes },
          ...singleCoverAsset ? [{ path: `${slug}/cover.${singleCoverAsset.ext}`, content: singleCoverAsset.bytes }] : []
        ],
        ...hadExisting ? { remove: [slug] } : {},
        message: `Publish ${titleEn}`,
        signal
      }));
    }
  }
  const pages = await ensurePages(gh, owner, repo, branch, signal);
  const siteUrl = pages.url;
  const url = `${siteUrl}${slug}/`;
  const status = await waitForPages(gh, owner, repo, commit, pagesTimeoutMs ?? DEFAULT_PAGES_TIMEOUT_MS, signal);
  if (status === "errored") {
    throw new StudioError(`GitHub Pages failed to build ${owner}/${repo} (status: errored).`, "PAGES_ERRORED");
  }
  if (!wall && !remove && dir) {
    const record = {
      url,
      siteUrl,
      repo: `${owner}/${repo}`,
      slug,
      publishedAt: now,
      buildId,
      status
    };
    await writeJson(paths.published(dir), record);
  } else if (wall && !remove) {
    for (const item of wallPlan) {
      const record = {
        url: `${siteUrl}${item.slug}/`,
        siteUrl,
        repo: `${owner}/${repo}`,
        slug: item.slug,
        publishedAt: repoManifest.games[item.slug]?.publishedAt ?? now,
        buildId: item.buildId,
        status
      };
      await writeJson(paths.published(item.game.project), record);
    }
  }
  return {
    ...dir ? { project: dir } : {},
    url,
    siteUrl,
    repo: `${owner}/${repo}`,
    slug,
    status,
    ...remove ? { removed: true } : {},
    ...status === "building" ? { note: "GitHub Pages is still deploying; the link may take a minute or two to open." } : {}
  };
}

// src/playtest.ts
import { copyFile as copyFile3, mkdir as mkdir7, readdir as readdir6, readFile as readFile10, rm as rm7, writeFile as writeFile5 } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { extname as extname4, join as join12 } from "node:path";
import { pathToFileURL } from "node:url";
var RENDERS_CONTRACT = 'Sidebar thumbnails and playtest close-ups of characters drawn in code come from game.js: window.__renderSlots(size) returns { <slot>: "data:image/png;base64,\u2026" } for slots that still hold template art (transparent PNG, size\xD7size, one character centred), and once after load the game posts { source: "czm-dsh-game-studio", type: "renders", renders: __renderSlots(256) } to window.parent. The voxel template builds both from MODELS; the collector template from drawCharacter(g, slot, size), the one function that draws each character for both the game and the close-ups, so a character drawn in code belongs there. A game without them shows the slot files (assets/\u2026) in the sidebar, which is right when you drew the characters into those files.';
var GAME_STATE_CONTRACT = `The playtest autopilot reads window.__gameState(), which must return { phase: "title" | "playing" | "won" | "lost", score, hearts, fps, hero: { x, y }, pickups: [{ x, y }], enemies: [{ x, y }], world: { w, h } } (positions in one world space; add heroOnScreen: false while the hero is out of view). It starts the round with a tap (phone) or Enter (desktop) and steers with the arrow keys. Keep this function when you rewrite game.js. A game not played by steering one hero with the arrow keys (grid, cards, aiming, rhythm, building, management) should also define window.__autoplay(state): during a playtest it is called about 10 times a second with the current __gameState() and makes one sensible move through the game's own functions (a valid swap, the first playable card, a shot at the hoop), so the playtest can play the real loop; players never trigger it, so it needs no rule or menu switch. Without it the autopilot only holds arrow keys toward the nearest pickup. Every keyboard action (steering, jump, dash, skills, cards) must also work by touch on phones: give active skills or jump/dash on-screen touch buttons bound to pointerdown (with stopPropagation), and track virtual joystick / button pointers by pointerId so one thumb can steer while the other taps a skill.`;
var PLAYTEST_PLATFORMS = ["web", "wechat"];
var KEEP_RUNS = 5;
var VIEWPORTS = {
  portrait: { width: 390, height: 844, touch: true },
  landscape: { width: 960, height: 540, touch: false },
  wechatLandscape: { width: 844, height: 390, touch: true }
};
var WX_CAPSULES = {
  portrait: { top: 51, bottom: 83, left: 291, right: 378, width: 87, height: 32 },
  landscape: { top: 12, bottom: 44, left: 745, right: 832, width: 87, height: 32 }
};
var KEYS = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" };
async function loadPlaywrightCore() {
  try {
    return await import("playwright-core");
  } catch {
    const roots = [
      process.env.DSH_GAME_STUDIO_ROOT,
      await readFile10(join12(homedir(), ".czm-dsh-game-studio", "repo-root"), "utf8").then((s) => s.trim(), () => "")
    ].filter((item) => Boolean(item));
    for (const root of roots) {
      try {
        const req = createRequire(join12(root, "package.json"));
        return req("playwright-core");
      } catch {
      }
    }
    throw new StudioError(
      "playwright-core is missing from this czm-dsh-game-studio install. Run `npm install` inside the czm-dsh-game-studio repository first.",
      "NO_BROWSER"
    );
  }
}
async function launchBrowser() {
  const { chromium } = await loadPlaywrightCore();
  const tried = [];
  for (const channel of ["chrome", "msedge"]) {
    try {
      const browser = await chromium.launch({ channel, headless: true });
      return { browser, name: channel === "chrome" ? "Google Chrome" : "Microsoft Edge" };
    } catch (error) {
      tried.push(`${channel}: ${String(error.message ?? error).split("\n")[0]}`);
    }
  }
  throw new StudioError(
    `Playtest needs Google Chrome or Microsoft Edge installed on this computer; neither could be started (${tried.join("; ")}). Ask the user to install one; do not try to download a browser.`,
    "NO_BROWSER"
  );
}
function checkRules(defaults, rules) {
  const unknown = Object.keys(rules).filter((key) => !(key in defaults));
  if (unknown.length > 0) {
    throw new StudioError(
      `Unknown rule${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}; this game's rules are: ${Object.keys(defaults).join(", ")}` + (unknown.some((key) => /auto|demo|bot|ai|cheat|play/iu.test(key)) ? ". To let the playtest play the game, define window.__autoplay(state) in game.js instead of a rule; it is only called during playtests." : ""),
      "BAD_RULES"
    );
  }
}
async function pruneRuns(dir) {
  const root = paths.playtests(dir);
  const runs = (await readdir6(root).catch(() => [])).filter((name2) => name2.startsWith("run-")).sort();
  for (const old of runs.slice(0, Math.max(0, runs.length - KEEP_RUNS))) {
    await rm7(join12(root, old), { recursive: true, force: true });
  }
}
function steer(state, stuck) {
  const hero = state.hero;
  if (!hero) return /* @__PURE__ */ new Set();
  const scale = state.world?.size ?? Math.max(state.world?.w ?? 0, state.world?.h ?? 0) ?? 40;
  const avoid = (scale || 40) * 0.1;
  let dx = 0;
  let dy = 0;
  let best;
  for (const p of state.pickups ?? []) {
    if (!best || (p.x - hero.x) ** 2 + (p.y - hero.y) ** 2 < (best.x - hero.x) ** 2 + (best.y - hero.y) ** 2) best = p;
  }
  if (best) {
    const d = Math.hypot(best.x - hero.x, best.y - hero.y) || 1;
    dx = (best.x - hero.x) / d;
    dy = (best.y - hero.y) / d;
  }
  for (const e of state.enemies ?? []) {
    const d = Math.hypot(hero.x - e.x, hero.y - e.y);
    if (d > 0 && d < avoid) {
      dx += (hero.x - e.x) / d * (avoid - d) / avoid * 2;
      dy += (hero.y - e.y) / d * (avoid - d) / avoid * 2;
    }
  }
  if (stuck) [dx, dy] = [-dy, dx];
  const want = /* @__PURE__ */ new Set();
  if (dx > 0.3) want.add("right");
  if (dx < -0.3) want.add("left");
  if (dy > 0.3) want.add("down");
  if (dy < -0.3) want.add("up");
  return want;
}
async function playtest(dir, options = {}) {
  const platform = options.platform ?? "web";
  if (!PLAYTEST_PLATFORMS.includes(platform)) {
    throw new StudioError(`Unknown playtest platform "${platform}". Available: ${PLAYTEST_PLATFORMS.join(", ")}`, "BAD_PLATFORM");
  }
  const seconds = Math.min(60, Math.max(1, Math.round(options.seconds ?? 15)));
  const manifest = await loadManifest(dir);
  const rules = options.rules ?? {};
  checkRules(manifest.rules ?? {}, rules);
  const html = await renderHtml(dir, { ...manifest, rules: { ...manifest.rules, ...rules } });
  const current = Object.keys(rules).length > 0 ? await renderHtml(dir, manifest) : html;
  const built = await readFile10(paths.artifact(dir), "utf8").catch(() => "");
  await mkdir7(paths.playtests(dir), { recursive: true });
  await pruneRuns(dir);
  const runDir = join12(paths.playtests(dir), `run-${(/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/gu, "-")}`);
  await mkdir7(runDir, { recursive: true });
  const gameFile = join12(runDir, "game.html");
  await writeFile5(gameFile, html);
  const landscape = options.portrait === void 0 ? manifest.orientation === "landscape" : options.portrait === false;
  const viewport = platform === "wechat" ? landscape ? VIEWPORTS.wechatLandscape : VIEWPORTS.portrait : landscape ? VIEWPORTS.landscape : VIEWPORTS.portrait;
  const capsuleRect = platform === "wechat" ? landscape ? WX_CAPSULES.landscape : WX_CAPSULES.portrait : void 0;
  const report = {
    runDir,
    browser: "",
    platform,
    viewport,
    ...capsuleRect ? { capsuleRect } : {},
    rules,
    phases: [],
    finalPhase: "",
    bestScore: 0,
    heroOffScreen: 0,
    errors: [],
    requests: [],
    shots: [],
    renders: [],
    fileSlots: [],
    notes: [],
    charactersOnly: options.charactersOnly === true,
    buildCurrent: built === current,
    drawsInCode: (manifest.runtime ?? []).length > 0 && (await templateSlots(dir, manifest)).length > 0,
    templateSlots: await templateSlots(dir, manifest),
    untouched: false,
    autoplay: "arrows"
  };
  report.untouched = Object.values(manifest.slots).filter((spec) => spec.transparent).length === report.templateSlots.length && await readFile10(paths.code(dir), "utf8").catch(() => "") === await readFile10(join12(templateDir(manifest.template), "game.js"), "utf8").catch(() => null);
  if (options.signal?.aborted) throw new StudioError("Playtest was cancelled", "CANCELLED");
  const { browser, name: name2 } = await launchBrowser();
  report.browser = name2;
  const onAbort = () => {
    void browser.close().catch(() => {
    });
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
      // Phone screenshots at 2× pixels so small UI text (cards, scores, menus) can be read without cropping;
      // real phones render at 2-3× anyway. The 960-wide landscape view is readable at 1×.
      deviceScaleFactor: options.scale ?? (viewport.touch ? 2 : 1)
    });
    if (platform === "wechat" && capsuleRect) {
      await context.addInitScript(({ vw, vh, cap }) => {
        const storage = /* @__PURE__ */ new Map();
        const safeArea = {
          top: cap.top,
          bottom: vh - (vh > vw ? 34 : 21),
          left: 0,
          right: vw,
          width: vw,
          height: vh - cap.top - (vh > vw ? 34 : 21),
          capsule: { ...cap },
          topHudY: cap.bottom + 8
        };
        window.__wxSafeArea = safeArea;
        window.__wxWebglContexts = 0;
        window.__inRenderSlots = false;
        const origGetCtx = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, attrs) {
          const ctx = origGetCtx.call(this, type, attrs);
          if (ctx && (type === "webgl" || type === "webgl2") && !window.__inRenderSlots) {
            if (!this.__countedWxGl) {
              ;
              this.__countedWxGl = true;
              window.__wxWebglContexts = (window.__wxWebglContexts || 0) + 1;
            }
          }
          return ctx;
        };
        const winInfo = {
          windowWidth: vw,
          windowHeight: vh,
          screenWidth: vw,
          screenHeight: vh,
          pixelRatio: 2,
          statusBarHeight: vh > vw ? 47 : 0,
          safeArea: { top: safeArea.top, bottom: safeArea.bottom, left: 0, right: vw, width: vw, height: safeArea.height }
        };
        window.wx = {
          getWindowInfo: () => ({ ...winInfo }),
          getSystemInfoSync: () => ({ ...winInfo, platform: "devtools", brand: "iPhone", model: "iPhone 15" }),
          getDeviceInfo: () => ({ platform: "devtools", brand: "iPhone", model: "iPhone 15" }),
          getMenuButtonBoundingClientRect: () => ({ ...cap }),
          getStorageSync: (k) => storage.get(String(k)) ?? "",
          setStorageSync: (k, v) => {
            storage.set(String(k), String(v));
          },
          removeStorageSync: (k) => {
            storage.delete(String(k));
          },
          clearStorageSync: () => {
            storage.clear();
          },
          vibrateShort: () => {
          },
          vibrateLong: () => {
          },
          showToast: () => {
          },
          showModal: () => {
          },
          showShareMenu: () => {
          },
          onShareAppMessage: () => {
          },
          onShareTimeline: () => {
          },
          createInnerAudioContext: () => ({
            src: "",
            loop: false,
            autoplay: false,
            volume: 1,
            play() {
            },
            pause() {
            },
            stop() {
            },
            seek() {
            },
            destroy() {
            },
            onCanplay() {
            },
            onEnded() {
            },
            onError() {
            }
          }),
          createRewardedVideoAd: () => {
            let onCloseCb = null;
            return {
              load: () => Promise.resolve(),
              show: () => {
                setTimeout(() => {
                  onCloseCb?.({ isEnded: true });
                }, 30);
                return Promise.resolve();
              },
              onLoad: () => {
              },
              offLoad: () => {
              },
              onError: () => {
              },
              offError: () => {
              },
              onClose: (fn) => {
                onCloseCb = fn;
              },
              offClose: () => {
                onCloseCb = null;
              }
            };
          }
        };
        let gameVal;
        Object.defineProperty(window, "GAME", {
          configurable: true,
          get() {
            return gameVal;
          },
          set(next) {
            if (next && typeof next === "object") {
              next.isWeChatMiniGame = true;
              next.safeArea = safeArea;
            }
            gameVal = next;
          }
        });
        document.addEventListener("DOMContentLoaded", () => {
          const pill = document.createElement("div");
          pill.id = "__dsh-wx-capsule-overlay";
          pill.style.cssText = `position:fixed;left:${cap.left}px;top:${cap.top}px;width:${cap.width}px;height:${cap.height}px;border-radius:16px;background:rgba(0,0,0,0.58);border:0.5px solid rgba(255,255,255,0.28);display:flex;align-items:center;justify-content:space-around;box-sizing:border-box;padding:0 8px;pointer-events:none;z-index:2147483647;color:#fff;font:700 13px/1 -apple-system,sans-serif;`;
          pill.innerHTML = '<span style="letter-spacing:1.5px">\u2022\u2022\u2022</span><span style="width:1px;height:16px;background:rgba(255,255,255,0.25)"></span><span style="font-size:15px">\u25CE</span>';
          (document.body || document.documentElement).appendChild(pill);
        });
      }, { vw: viewport.width, vh: viewport.height, cap: capsuleRect });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(15e3);
    const fileUrl = pathToFileURL(gameFile).href;
    page.on("console", (message) => {
      if (message.type() === "error") report.errors.push(message.text().slice(0, 300));
    });
    page.on("pageerror", (error) => {
      report.errors.push(String(error.message ?? error).slice(0, 300));
    });
    page.on("request", (request) => {
      const url = request.url();
      if (url !== fileUrl && !url.startsWith("data:") && !url.startsWith("blob:")) report.requests.push(url.slice(0, 200));
    });
    const started = Date.now();
    const shot = async (shotName) => {
      const file = join12(runDir, `${shotName}.jpg`);
      await page.screenshot({ path: file, type: "jpeg", quality: 75 });
      report.shots.push({ name: shotName, file, mediaType: "image/jpeg" });
    };
    const read = async () => {
      const state2 = await page.evaluate("window.__gameState()");
      const last2 = report.phases.at(-1);
      if (!last2 || last2.phase !== state2.phase) report.phases.push({ phase: state2.phase, at: Math.round((Date.now() - started) / 100) / 10 });
      report.bestScore = Math.max(report.bestScore, Number(state2.score) || 0);
      if (state2.heroOnScreen === false) report.heroOffScreen += 1;
      return state2;
    };
    await page.goto(fileUrl);
    try {
      await page.waitForFunction('typeof window.__gameState === "function"', void 0, { timeout: 1e4 });
    } catch {
      report.notes.push("The game never exposed window.__gameState(); the autopilot could not play it.");
      await shot("title");
      report.finalPhase = "unknown";
      return report;
    }
    await page.waitForTimeout(report.charactersOnly ? 300 : 800);
    await read();
    if (!report.charactersOnly) await shot("title");
    const size = report.charactersOnly ? 384 : 256;
    const renders = await page.evaluate(`(() => {
      window.__inRenderSlots = true
      try { return typeof window.__renderSlots === 'function' ? window.__renderSlots(${size}) : null }
      finally { window.__inRenderSlots = false }
    })()`).catch((error) => {
      report.errors.push(`__renderSlots failed: ${error.message.slice(0, 200)}`);
      return null;
    });
    if (renders && Object.keys(renders).length > 0) {
      await mkdir7(paths.renders(dir), { recursive: true });
      for (const [slot, url] of Object.entries(renders)) {
        if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) continue;
        const png = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
        await writeFile5(join12(paths.renders(dir), `${slot}.png`), png);
        report.renders.push(slot);
        if (report.charactersOnly) {
          const file = join12(runDir, `${slot}.png`);
          await writeFile5(file, png);
          report.shots.push({ name: slot, file, mediaType: "image/png" });
        }
      }
    }
    if (report.charactersOnly) {
      for (const [slot, spec] of Object.entries(manifest.slots)) {
        if (report.renders.includes(slot)) continue;
        const data = await readFile10(join12(dir, spec.file)).catch(() => void 0);
        const mime = FILE_TYPES[extname4(spec.file).toLowerCase()];
        if (data === void 0 || mime === void 0) continue;
        const png = await page.evaluate(`(async ([url, size]) => {
          const image = new Image(); image.src = url; await image.decode()
          const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size
          const ar = (image.naturalWidth || size) / (image.naturalHeight || size)
          const w = ar >= 1 ? size : size * ar, h = ar >= 1 ? size / ar : size
          canvas.getContext('2d').drawImage(image, (size - w) / 2, (size - h) / 2, w, h)
          return canvas.toDataURL('image/png')
        })(${JSON.stringify([`data:${mime};base64,${data.toString("base64")}`, size])})`).catch(() => null);
        if (typeof png !== "string" || !png.startsWith("data:image/png;base64,")) continue;
        const file = join12(runDir, `${slot}.png`);
        await writeFile5(file, Buffer.from(png.slice(png.indexOf(",") + 1), "base64"));
        report.shots.push({ name: slot, file, mediaType: "image/png" });
        report.fileSlots.push(slot);
      }
      if (report.renders.length === 0 && report.fileSlots.length === 0) {
        throw new StudioError(
          report.errors.length > 0 ? `The game's window.__renderSlots failed: ${report.errors.at(-1)}` : "Could not draw any character close-up: window.__renderSlots returned nothing and no slot file could be shown.",
          "NO_RENDERS"
        );
      }
      report.finalPhase = "title";
      return report;
    }
    if (renders && Object.keys(renders).length > 0) {
      const sheet = await page.evaluate(`(async renders => {
        const slots = Object.keys(renders)
        const canvas = document.createElement('canvas')
        canvas.width = 256 * slots.length; canvas.height = 284
        const g = canvas.getContext('2d')
        g.fillStyle = '#2b2f3a'; g.fillRect(0, 0, canvas.width, canvas.height)
        for (let i = 0; i < slots.length; i++) {
          const image = new Image(); image.src = renders[slots[i]]; await image.decode()
          g.drawImage(image, i * 256, 0, 256, 256)
          g.fillStyle = '#e8ecf4'; g.font = '16px sans-serif'; g.textAlign = 'center'
          g.fillText(slots[i], i * 256 + 128, 276)
        }
        return canvas.toDataURL('image/png')
      })(${JSON.stringify(renders)})`);
      const file = join12(runDir, "characters.png");
      await writeFile5(file, Buffer.from(sheet.slice(sheet.indexOf(",") + 1), "base64"));
      report.shots.push({ name: "characters", file, mediaType: "image/png" });
    }
    if (viewport.touch) await page.touchscreen.tap(viewport.width / 2, viewport.height / 2);
    else await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    let state = await read();
    if (state.phase === "title") {
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      state = await read();
      if (state.phase === "title") report.notes.push(viewport.touch ? "A tap did not start the game; a key press was needed or nothing started it." : "Enter did not start the game.");
    }
    const selfPlay = await page.evaluate('typeof window.__autoplay === "function"').catch(() => false) === true;
    if (selfPlay) report.autoplay = "game";
    let selfPlayBroken = false;
    const held = /* @__PURE__ */ new Set();
    const fps = [];
    let last = state.hero;
    let still = 0;
    let midTaken = false;
    const roundDuration = Number(rules.duration ?? manifest.rules?.duration ?? NaN);
    const playStarted = Date.now();
    const deadline = playStarted + seconds * 1e3;
    while (Date.now() < deadline) {
      state = await read();
      if (state.phase !== "playing") break;
      if (typeof state.fps === "number" && Date.now() - started > 1500) fps.push(state.fps);
      if (selfPlay) {
        if (!selfPlayBroken) {
          await page.evaluate("window.__autoplay(window.__gameState())").catch((error) => {
            selfPlayBroken = true;
            report.errors.push(`window.__autoplay failed: ${error.message.slice(0, 200)}`);
          });
        }
      } else {
        const moved = last && state.hero ? Math.hypot(state.hero.x - last.x, state.hero.y - last.y) : 1;
        still = held.size > 0 && moved < 1e-3 * (state.world?.size ?? state.world?.w ?? 40) ? still + 1 : 0;
        last = state.hero;
        const want = steer(state, still >= 4);
        for (const key of held) if (!want.has(key)) {
          await page.keyboard.up(KEYS[key]);
          held.delete(key);
        }
        for (const key of want) if (!held.has(key)) {
          await page.keyboard.down(KEYS[key]);
          held.add(key);
        }
      }
      const elapsedMs = typeof state.time === "number" && Number.isFinite(roundDuration) && roundDuration > 0 ? (roundDuration - state.time) * 1e3 : Date.now() - playStarted;
      if (!midTaken && elapsedMs > seconds * 500) {
        await shot("mid");
        midTaken = true;
      }
      await page.waitForTimeout(100);
    }
    for (const key of held) await page.keyboard.up(KEYS[key]);
    if (!midTaken && report.phases.some((p) => p.phase === "playing")) report.notes.push("The round ended before the midpoint screenshot.");
    if (state.phase === "won" || state.phase === "lost") await page.waitForTimeout(700);
    state = await read();
    await shot("end");
    if (platform === "wechat") {
      const glContexts = await page.evaluate("Number(window.__wxWebglContexts || 0)").catch(() => 0);
      if (glContexts > 1) {
        report.notes.push(
          `WeChat Mini Game warning: the game created ${glContexts} active WebGL contexts; real iOS/Android WeChat supports only 1 WebGL context on screenCanvas.`
        );
      }
    }
    report.finalPhase = state.phase;
    if (typeof state.hearts === "number") report.hearts = state.hearts;
    if (fps.length > 0) report.fps = { min: Math.min(...fps), avg: Math.round(fps.reduce((a, b) => a + b, 0) / fps.length) };
    if (state.phase === "playing") report.notes.push(`Still playing after ${seconds}s; pass rules such as {"duration": 3} to reach the end screen quickly.`);
    const cover = report.shots.find((item) => item.name === "mid") ?? report.shots.find((item) => item.name === "title");
    if (cover) await copyFile3(cover.file, paths.cover(dir)).catch(() => {
    });
    return report;
  } catch (error) {
    if (options.signal?.aborted) throw new StudioError("Playtest was cancelled", "CANCELLED");
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await browser.close().catch(() => {
    });
  }
}
var FILE_TYPES = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
async function templateSlots(dir, manifest) {
  try {
    return Object.values((await loadLedger(dir)).assets).filter((record) => record?.source === "template" && manifest.slots[record.slot]?.transparent === true).map((record) => record.slot);
  } catch {
    return [];
  }
}
function fileSlotsLine(report) {
  const template = report.fileSlots.filter((slot) => report.templateSlots.includes(slot));
  return `Slot files, which the sidebar shows as they are: ${report.fileSlots.join(", ")}.` + (template.length > 0 ? ` ${template.join(", ")} still hold the template's art; if game.js draws those characters in code instead, draw them in drawCharacter() and keep window.__renderSlots so the sidebar matches.` : " Nothing else is needed for them.");
}
function sidebarLine(report) {
  const slots = report.renders.join(", ");
  return report.buildCurrent ? `The sidebar already uses these as the thumbnails of ${slots}; nothing else is needed.` : `After game_studio_build the sidebar uses these as the thumbnails of ${slots}; nothing else is needed.`;
}
function describePlaytest(report) {
  if (report.charactersOnly) {
    return [
      ...report.renders.length > 0 ? [`Character close-ups from the latest game code, drawn in ${report.browser}: ${report.renders.join(", ")}.`] : [],
      ...report.fileSlots.length > 0 ? [fileSlotsLine(report)] : [],
      ...report.errors.length > 0 ? [`Errors (${report.errors.length}):
${report.errors.slice(0, 10).map((e) => `  - ${e}`).join("\n")}`] : [],
      ...report.renders.length > 0 ? [sidebarLine(report)] : [],
      `Images: ${report.shots.map((s) => s.file).join(", ")}`
    ].join("\n");
  }
  const lines = [
    `Playtest in ${report.browser}${report.platform === "wechat" ? " (WeChat Mini Game simulation)" : ""}, ${report.viewport.width}\xD7${report.viewport.height}${report.viewport.touch ? " touch, screenshots at 2\xD7 pixels" : ""}` + (report.capsuleRect ? `, WeChat capsule at (${report.capsuleRect.left},${report.capsuleRect.top})-(${report.capsuleRect.right},${report.capsuleRect.bottom}) \u2014 keep top-right buttons below y=${report.capsuleRect.bottom + 8}` : "") + (Object.keys(report.rules).length > 0 ? `, rules for this run only: ${JSON.stringify(report.rules)}` : "") + (report.autoplay === "game" ? "; played by the game's own window.__autoplay" : "; played by arrow keys toward the nearest pickup"),
    `Phases: ${report.phases.map((p) => `${p.phase}@${p.at}s`).join(" \u2192 ") || "none"}; final: ${report.finalPhase}`,
    `Best score: ${report.bestScore}${report.hearts !== void 0 ? `; hearts left: ${report.hearts}` : ""}` + (report.fps ? `; fps min ${report.fps.min}, avg ${report.fps.avg}` : "")
  ];
  if (report.heroOffScreen > 0) lines.push(`Hero left the camera view in ${report.heroOffScreen} samples.`);
  lines.push(report.errors.length > 0 ? `Errors (${report.errors.length}):
${report.errors.slice(0, 10).map((e) => `  - ${e}`).join("\n")}` : "Errors: none");
  if (report.requests.length > 0) lines.push(`Network requests (the build should make none): ${report.requests.slice(0, 5).join(", ")}`);
  if (report.renders.length > 0) lines.push(`Character close-ups: ${report.renders.join(", ")}. ${sidebarLine(report)}`);
  else if (report.drawsInCode) lines.push(`No character close-ups, so the sidebar shows the template's icon files. ${RENDERS_CONTRACT}`);
  else if (report.templateSlots.length > 0 && !report.untouched) {
    lines.push(`No character close-ups, so the sidebar shows the template's files for ${report.templateSlots.join(", ")}. If game.js now draws those characters in code, draw them in drawCharacter() and keep window.__renderSlots from the template so the sidebar matches; if you meant to keep or replace the files, nothing is needed.`);
  }
  if (report.autoplay === "arrows" && report.bestScore === 0 && report.phases.some((p) => p.phase === "playing")) {
    lines.push("The arrow-key autopilot scored nothing. If this game is not played by steering a hero with the arrow keys, define window.__autoplay(state) in game.js so the playtest plays its real loop (see the tool description); do not add a rule for it.");
  }
  for (const note of report.notes) lines.push(`Note: ${note}`);
  const clean = report.errors.length === 0 && report.requests.length === 0 && report.heroOffScreen === 0 && report.phases.some((p) => p.phase === "playing") && (report.fps === void 0 || report.fps.min >= 30);
  if (clean && !report.buildCurrent) lines.push("Checks passed, but the sidebar still plays an older build: call game_studio_build.");
  else if (clean && !report.untouched) {
    lines.push("All checks passed. If the game already matches what the user asked for (their characters, setting and rules), it is ready: export it and tell the user. More polish is optional; offer it instead of doing it unasked.");
  }
  lines.push(`Screenshots: ${report.shots.map((s) => s.file).join(", ")}`);
  return lines.join("\n");
}

// src/reference.ts
import { readFile as readFile11, realpath, stat as stat5 } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { basename as basename4, isAbsolute as isAbsolute3, join as join13, sep as sep2 } from "node:path";
var MAX_BYTES = 20 * 1024 * 1024;
function sniff(data) {
  if (data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71) return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (data.length > 12 && String.fromCharCode(...data.subarray(0, 4)) === "RIFF" && String.fromCharCode(...data.subarray(8, 12)) === "WEBP") return "image/webp";
  return void 0;
}
function attachmentRoots() {
  return [join13(process.env.DSH_HOME || join13(homedir2(), ".dsh"), "attachments")];
}
async function inside(path, root) {
  try {
    const [real, base] = await Promise.all([realpath(path), realpath(root)]);
    return real === base || real.startsWith(base + sep2);
  } catch {
    return false;
  }
}
async function loadReference(cwd, path) {
  let file;
  let fromChat = false;
  if (isAbsolute3(path)) {
    fromChat = !await inside(path, cwd) && (await Promise.all(attachmentRoots().map((root) => inside(path, root)))).some(Boolean);
    if (!fromChat && !await inside(path, cwd)) throw new StudioError("A reference image must be in the working directory or a chat attachment", "BAD_REFERENCE");
    file = path;
  } else {
    file = resolveInside(cwd, path);
    if (!await inside(file, cwd)) throw new StudioError("A reference image must be in the working directory or a chat attachment", "BAD_REFERENCE");
  }
  let info;
  try {
    info = await stat5(file);
  } catch {
    throw new StudioError(`Reference image not found: ${path}`, "BAD_REFERENCE");
  }
  if (!info.isFile() || info.size > MAX_BYTES) throw new StudioError("A reference image must be a file under 20 MB", "BAD_REFERENCE");
  const data = new Uint8Array(await readFile11(file));
  const mime = sniff(data);
  if (mime === void 0) throw new StudioError("A reference image must be a PNG, JPEG or WebP picture", "BAD_REFERENCE");
  if (fromChat) return { data, mime, name: `chat-attachment.${mime.split("/")[1].replace("jpeg", "jpg")}`, sha256: sha256(data), fromChat };
  return { data, mime, name: basename4(file), sha256: sha256(data) };
}

// src/spend.ts
function spendNotice(plan) {
  const notice = baseNotice(plan);
  if (!plan.reference) return notice;
  if (plan.referenceFromChat) {
    return {
      en: `${notice.en} Following the image you attached in chat, which is sent to the service.`,
      zh: `${notice.zh} \u6309\u4F60\u5728\u804A\u5929\u91CC\u9644\u4E0A\u7684\u56FE\u6765\u753B\uFF0C\u8FD9\u5F20\u56FE\u4F1A\u53D1\u7ED9\u751F\u56FE\u670D\u52A1\u3002`
    };
  }
  return {
    en: `${notice.en} Following your reference image "${plan.reference}", which is sent to the service.`,
    zh: `${notice.zh} \u6309\u53C2\u8003\u56FE\u300C${plan.reference}\u300D\u6765\u753B\uFF0C\u8FD9\u5F20\u56FE\u4F1A\u53D1\u7ED9\u751F\u56FE\u670D\u52A1\u3002`
  };
}
function baseNotice(plan) {
  const { count, label } = plan;
  const plural = count === 1 ? "image" : "images";
  if (plan.provider === "openai") {
    const estimate = estimateOpenaiCost(plan.model, plan.quality, plan.wide, count, plan.reference !== void 0);
    const cost = estimate === null ? "priced by OpenAI per token (no estimate for this quality yet)" : `about ${formatUsd(estimate)}`;
    const costZh = estimate === null ? "\u6309 OpenAI token \u8BA1\u8D39\uFF08\u8FD9\u4E2A\u8D28\u91CF\u6863\u8FD8\u6CA1\u6709\u4F30\u4EF7\uFF09" : `\u9884\u8BA1\u7EA6 ${formatUsd(estimate)}`;
    return {
      en: `Generate ${count} "${label}" ${plural} with OpenAI ${plan.model} (${plan.quality}): ${cost}, billed to your OpenAI key; usually under a minute.`,
      zh: `\u7528 OpenAI ${plan.model} \u751F\u6210 ${count} \u5F20\u300C${label}\u300D\uFF08${plan.quality}\uFF09\uFF1A${costZh}\uFF0C\u4ECE\u4F60\u7684 OpenAI key \u6263\u8D39\uFF0C\u901A\u5E38 1 \u5206\u949F\u5185\u5B8C\u6210\u3002`
    };
  }
  return {
    en: `Generate ${count} "${label}" ${plural} with your Codex CLI: uses your Codex plan (roughly 35-50k Codex tokens per image), about 2-3 minutes each, in the background.`,
    zh: `\u7528\u4F60\u7684 Codex CLI \u751F\u6210 ${count} \u5F20\u300C${label}\u300D\uFF1A\u6D88\u8017\u4F60\u7684 Codex \u989D\u5EA6\uFF08\u6BCF\u5F20\u7EA6 3.5\u20135 \u4E07 token\uFF09\uFF0C\u6BCF\u5F20\u7EA6 2\u20133 \u5206\u949F\uFF0C\u540E\u53F0\u8FDB\u884C\u3002`
  };
}
var NOBODY = "Ask the user in chat first; to generate without asking, set the plugin option confirmSpending to false.";
var NOBODY_SHARE = 'Ask the user to press "Play on phone" in the Game Studio sidebar instead.';
function askToSpend(approval, exec, toolName, notice) {
  return askUser(approval, exec, toolName, notice, "spend");
}
function askToShare(approval, exec, toolName, notice) {
  return askUser(approval, exec, toolName, notice, "share");
}
async function askUser(approval, exec, toolName, notice, kind) {
  const fallback = kind === "spend" ? NOBODY : NOBODY_SHARE;
  if (approval === void 0 || exec?.agent === void 0) {
    throw new StudioError(`Nobody can approve this ${kind} in this session. ${fallback}`, "NO_APPROVAL");
  }
  const outcome = await approval.request({
    agent: exec.agent,
    toolName,
    ...exec.callId !== void 0 ? { callId: exec.callId } : {},
    reason: notice.en,
    displayReason: notice,
    signal: exec.signal
  });
  if (outcome === "allowed-once") return;
  if (outcome === "rejected") throw new StudioError(`The user declined: ${notice.en} Ask what they would like instead.`, "DECLINED");
  if (outcome === "cancelled") throw new StudioError("This was cancelled before it started.", "CANCELLED");
  throw new StudioError(`Nobody could approve this ${kind} (no approval prompt, or the approval policy is "never"). ${fallback}`, "NO_APPROVAL");
}

// src/wechat.ts
import { spawn as spawn4, spawnSync } from "node:child_process";
import { copyFile as copyFile4, mkdir as mkdir8, readdir as readdir7, readFile as readFile12, rm as rm8, stat as stat6 } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename as basename5, extname as extname5, join as join14 } from "node:path";
var WX_MAIN_PACKAGE_LIMIT_BYTES = 4 * 1024 * 1024;
var STUDIO_WX_MANIFEST = ".studio-wx-manifest.json";
var SUBMISSION_DRAFT_FILE = "WECHAT_SUBMISSION_DRAFT.md";
var WX_SANDBOX_PREAMBLE = [
  "/* Auto-generated WeChat WASubContext sandbox bridge \u2014 edit root game.js instead */",
  'var __wxRoot = (typeof GameGlobal !== "undefined") ? GameGlobal : ((typeof globalThis !== "undefined") ? globalThis : this);',
  "var window = __wxRoot.window || __wxRoot;",
  "var self = __wxRoot.self || window;",
  "var document = __wxRoot.document;",
  "var navigator = __wxRoot.navigator;",
  "var performance = __wxRoot.performance;",
  "var localStorage = __wxRoot.__wxStorage;",
  "try { if (!localStorage) localStorage = __wxRoot.localStorage; } catch (_e) {}",
  "var Image = __wxRoot.Image;",
  "var AudioContext = __wxRoot.AudioContext || window.AudioContext;",
  "var webkitAudioContext = __wxRoot.webkitAudioContext || window.webkitAudioContext || AudioContext;",
  "var HTMLCanvasElement = __wxRoot.HTMLCanvasElement;",
  "var FinalizationRegistry = __wxRoot.FinalizationRegistry;",
  "var CustomEvent = __wxRoot.CustomEvent;",
  "var requestAnimationFrame = function (cb) { return (__wxRoot.requestAnimationFrame || window.requestAnimationFrame).call(window, cb); };",
  "var cancelAnimationFrame = function (id) { return (__wxRoot.cancelAnimationFrame || window.cancelAnimationFrame).call(window, id); };",
  ""
].join("\n");
async function fileExists(path) {
  try {
    await stat6(path);
    return true;
  } catch {
    return false;
  }
}
function validateAppId(appid) {
  const clean = appid.trim();
  if (!clean || /\s/u.test(clean)) {
    throw new StudioError(`Invalid WeChat AppID "${appid}". Pass "touristappid" for local preview or a real "wx..." AppID.`, "WX_BAD_APPID");
  }
  return clean;
}
async function rasterizeSvgsToPng(items, signal) {
  const pngs = /* @__PURE__ */ new Map();
  if (items.length === 0) return { pngs };
  let browserHandle;
  try {
    browserHandle = await launchBrowser();
  } catch (err) {
    return { pngs, fallbackReason: err instanceof Error ? err.message : String(err) };
  }
  const onAbort = () => {
    void browserHandle?.browser.close().catch(() => {
    });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const page = await browserHandle.browser.newPage({ viewport: { width: 512, height: 512 } });
    await page.goto("about:blank");
    for (const item of items) {
      if (signal?.aborted) throw new StudioError("WeChat export cancelled", "CANCELLED");
      const dataUrl = `data:image/svg+xml;base64,${item.svgData.toString("base64")}`;
      const outUrl = await page.evaluate(async ([src, w, h]) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const g = cv.getContext("2d");
        const iw = img.naturalWidth || w;
        const ih = img.naturalHeight || h;
        const scale = Math.min(w / iw, h / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        return cv.toDataURL("image/png");
      }, [dataUrl, item.size[0], item.size[1]]);
      if (typeof outUrl === "string" && outUrl.startsWith("data:image/png;base64,")) {
        pngs.set(item.slot, Buffer.from(outUrl.slice(outUrl.indexOf(",") + 1), "base64"));
      }
    }
    return { pngs };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await browserHandle.browser.close().catch(() => {
    });
  }
}
async function measureUploadablePackage(outDir) {
  const breakdown = { codeBytes: 0, imageBytes: 0, audioBytes: 0, otherBytes: 0 };
  const ignoreNames = /* @__PURE__ */ new Set([".DS_Store", STUDIO_WX_MANIFEST]);
  async function walk(curr, relPrefix) {
    const entries = await readdir7(curr, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreNames.has(entry.name)) continue;
      if (entry.name.toLowerCase().endsWith(".md")) continue;
      const full = join14(curr, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        const size = (await stat6(full)).size;
        const ext = extname5(entry.name).toLowerCase();
        if (ext === ".js" || ext === ".json") breakdown.codeBytes += size;
        else if (rel.startsWith("images/") || [".png", ".jpg", ".jpeg", ".webp", ".svg"].includes(ext)) breakdown.imageBytes += size;
        else if (rel.startsWith("audio/") || [".mp3", ".wav", ".ogg", ".m4a"].includes(ext)) breakdown.audioBytes += size;
        else breakdown.otherBytes += size;
      }
    }
  }
  await walk(outDir, "");
  const total = breakdown.codeBytes + breakdown.imageBytes + breakdown.audioBytes + breakdown.otherBytes;
  return { total, breakdown };
}
function auditGameForWechat(manifest, gameJsSource, appid) {
  const warnings = [];
  if (/[A-Za-z]/u.test(manifest.title)) {
    warnings.push(
      `Title "${manifest.title}" contains ASCII English letters. Personal/unlicensed WeChat Mini Games require pure simplified Chinese titles matching the MP console and in-game title screen.`
    );
  }
  if (/\bcreateElement\s*\(\s*['"](?:div|span|button|p|section|h[1-6])['"]\s*\)/u.test(gameJsSource)) {
    warnings.push(
      "game.js creates HTML DOM elements (div/span/button), which WeChat Mini Game native JSC/V8 runtimes do not render on screen. Draw all HUD, cards, and buttons on Canvas 2D (or a Three.js CanvasTexture ortho overlay on the main WebGL canvas)."
    );
  }
  const webglRendererMatches = gameJsSource.match(/new\s+THREE\.WebGLRenderer\b/gu) ?? [];
  if (webglRendererMatches.length > 1 && !/\bif\s*\(\s*!parentWindow\s*\)/u.test(gameJsSource)) {
    warnings.push(
      `game.js instantiates THREE.WebGLRenderer ${webglRendererMatches.length} times. Real iOS/Android WeChat supports only 1 active WebGL context on screenCanvas; guard any thumbnail/offscreen WebGLRenderer so it never runs in WeChat.`
    );
  }
  if (appid === "touristappid") {
    warnings.push(
      'AppID is currently "touristappid" (good for local WeChat DevTools preview). Pass your real `appid: "wx..."` before calling game_studio_upload_wechat.'
    );
  }
  return warnings;
}
function renderWeappAdapterSource() {
  return `/**
 * Universal WeChat Mini Game DOM/BOM + WebGL2 + Canvas2D + Pointer/Touch + WebAudio Adapter
 * Generated by @local/czm-dsh-game-studio
 *
 * Invariant: The VERY FIRST wx.createCanvas() call is the on-screen main canvas (#game).
 */
(function () {
  'use strict';

  if (typeof wx === 'undefined' || !wx || typeof wx.createCanvas !== 'function') return;

  var root = (typeof GameGlobal !== 'undefined') ? GameGlobal : ((typeof window !== 'undefined') ? window : globalThis);

  function safeSet(obj, key, val) {
    if (!obj) return;
    try {
      obj[key] = val;
      if (obj[key] === val) return;
    } catch (e) { /* ignore */ }
    try {
      Object.defineProperty(obj, key, { value: val, configurable: true, writable: true });
    } catch (e2) { /* read-only in simulator WebView */ }
  }

  if (!root.window) safeSet(root, 'window', root);
  var win = root.window || root;
  if (!root.self) safeSet(root, 'self', win);
  if (!win.self) safeSet(win, 'self', win);
  safeSet(win, 'parent', win);
  safeSet(win, 'top', win);

  function readWinMetrics() {
    var w = 375, h = 667, dpr = 2, statusBar = 44;
    var safe = null;
    try {
      var info = (typeof wx.getWindowInfo === 'function') ? wx.getWindowInfo() : wx.getSystemInfoSync();
      if (info) {
        w = info.windowWidth || info.screenWidth || w;
        h = info.windowHeight || info.screenHeight || h;
        dpr = info.pixelRatio || info.devicePixelRatio || dpr;
        statusBar = info.statusBarHeight || statusBar;
        safe = info.safeArea || null;
      }
    } catch (e) { /* ignore */ }
    var cap = { top: statusBar + 4, bottom: statusBar + 36, left: Math.max(0, w - 99), right: Math.max(0, w - 12), width: 87, height: 32 };
    try {
      if (typeof wx.getMenuButtonBoundingClientRect === 'function') {
        var rect = wx.getMenuButtonBoundingClientRect();
        if (rect && rect.width > 0 && rect.bottom > 0) cap = rect;
      }
    } catch (e2) { /* ignore */ }
    return {
      w: w,
      h: h,
      dpr: dpr,
      safeArea: {
        top: (safe && safe.top) || statusBar,
        bottom: (safe && safe.bottom) || h,
        left: (safe && safe.left) || 0,
        right: (safe && safe.right) || w,
        width: (safe && safe.width) || w,
        height: (safe && safe.height) || h,
        capsule: cap,
        topHudY: cap.bottom + 8
      }
    };
  }

  var metrics = readWinMetrics();
  safeSet(win, 'innerWidth', metrics.w);
  safeSet(win, 'innerHeight', metrics.h);
  safeSet(win, 'devicePixelRatio', metrics.dpr);
  safeSet(win, '__wxSafeArea', metrics.safeArea);
  if (root !== win) {
    safeSet(root, 'innerWidth', metrics.w);
    safeSet(root, 'innerHeight', metrics.h);
    safeSet(root, 'devicePixelRatio', metrics.dpr);
    safeSet(root, '__wxSafeArea', metrics.safeArea);
  }

  if (typeof win.FinalizationRegistry === 'undefined') {
    var FR = function () {};
    FR.prototype.register = function () {};
    FR.prototype.unregister = function () {};
    safeSet(win, 'FinalizationRegistry', FR);
    safeSet(root, 'FinalizationRegistry', FR);
  }
  if (typeof win.CustomEvent === 'undefined') {
    var CE = function (type, params) {
      this.type = type;
      this.detail = params && params.detail !== undefined ? params.detail : null;
    };
    safeSet(win, 'CustomEvent', CE);
    safeSet(root, 'CustomEvent', CE);
  }

  if (!win.performance || typeof win.performance.now !== 'function') {
    var wxPerf = (typeof wx.getPerformance === 'function') ? wx.getPerformance() : null;
    var t0 = Date.now();
    var perfObj = {
      now: function () {
        if (wxPerf && typeof wxPerf.now === 'function') {
          var v = wxPerf.now();
          return v > 1e13 ? v * 0.001 : v;
        }
        return Date.now() - t0;
      }
    };
    safeSet(win, 'performance', perfObj);
    safeSet(root, 'performance', perfObj);
  }

  var sysPlatform = 'wechat';
  try {
    var devInfo = (typeof wx.getDeviceInfo === 'function') ? wx.getDeviceInfo() : wx.getSystemInfoSync();
    if (devInfo && devInfo.platform) sysPlatform = devInfo.platform;
  } catch (e) { /* ignore */ }
  if (!win.navigator) {
    var navObj = {
      userAgent: 'Mozilla/5.0 (' + sysPlatform + ') AppleWebKit/605.1.15 MiniGame WeChat',
      platform: sysPlatform,
      language: 'zh-CN',
      maxTouchPoints: 5
    };
    safeSet(win, 'navigator', navObj);
    safeSet(root, 'navigator', navObj);
  }

  if (!win.AudioContext && !win.webkitAudioContext && typeof wx.createWebAudioContext === 'function') {
    var WxAudioCtx = function () { return wx.createWebAudioContext(); };
    safeSet(win, 'AudioContext', WxAudioCtx);
    safeSet(win, 'webkitAudioContext', WxAudioCtx);
    safeSet(root, 'AudioContext', WxAudioCtx);
    safeSet(root, 'webkitAudioContext', WxAudioCtx);
  }

  var boundRaf = (typeof win.requestAnimationFrame === 'function')
    ? win.requestAnimationFrame.bind(win)
    : ((typeof requestAnimationFrame === 'function')
        ? requestAnimationFrame
        : function (cb) { return setTimeout(function () { cb(win.performance.now()); }, 16); });
  var boundCaf = (typeof win.cancelAnimationFrame === 'function')
    ? win.cancelAnimationFrame.bind(win)
    : ((typeof cancelAnimationFrame === 'function') ? cancelAnimationFrame : clearTimeout);
  safeSet(win, 'requestAnimationFrame', boundRaf);
  safeSet(win, 'cancelAnimationFrame', boundCaf);
  safeSet(root, 'requestAnimationFrame', boundRaf);
  safeSet(root, 'cancelAnimationFrame', boundCaf);

  var wxStorageShim = {
    getItem: function (k) {
      try {
        var v = wx.getStorageSync(String(k));
        return (v === undefined || v === null || v === '') ? null : String(v);
      } catch (e) { return null; }
    },
    setItem: function (k, v) {
      try { wx.setStorageSync(String(k), String(v)); } catch (e) { /* ignore */ }
    },
    removeItem: function (k) {
      try { wx.removeStorageSync(String(k)); } catch (e) { /* ignore */ }
    },
    clear: function () {
      try { wx.clearStorageSync(); } catch (e) { /* ignore */ }
    }
  };
  safeSet(win, '__wxStorage', wxStorageShim);
  safeSet(root, '__wxStorage', wxStorageShim);
  var hasLocalStorage = false;
  try { hasLocalStorage = !!win.localStorage; } catch (e) { hasLocalStorage = false; }
  if (!hasLocalStorage) {
    safeSet(win, 'localStorage', wxStorageShim);
    safeSet(root, 'localStorage', wxStorageShim);
  }

  var winListeners = {};
  var docListeners = {};
  var canvasListeners = {};

  function addRegListener(bag, type, fn) {
    if (!type || typeof fn !== 'function') return;
    if (!bag[type]) bag[type] = [];
    if (bag[type].indexOf(fn) === -1) bag[type].push(fn);
  }
  function removeRegListener(bag, type, fn) {
    if (!type || !bag[type]) return;
    var idx = bag[type].indexOf(fn);
    if (idx >= 0) bag[type].splice(idx, 1);
  }
  function hasRegListener(bag, type) {
    return !!(bag[type] && bag[type].length > 0);
  }
  function emitReg(bag, type, ev) {
    var list = bag[type];
    if (!list || !list.length) return;
    var copy = list.slice();
    for (var i = 0; i < copy.length; i++) {
      try { copy[i].call(win, ev); } catch (e) { console.error('[weapp-adapter listener]', type, e); }
    }
  }

  function patchCanvas(cv, isScreen) {
    if (!cv || cv.__dshPatched) return cv;
    cv.__dshPatched = true;
    if (!cv.style) {
      try { cv.style = {}; } catch (e) { /* ignore */ }
    }
    if (!cv.tagName) safeSet(cv, 'tagName', 'CANVAS');
    if (!cv.nodeName) safeSet(cv, 'nodeName', 'CANVAS');

    var origGetContext = cv.getContext ? cv.getContext.bind(cv) : null;
    function patch2DContext(ctx) {
      if (!ctx || ctx.__dsh2dPatched) return ctx;
      ctx.__dsh2dPatched = true;
      if (typeof ctx.roundRect !== 'function') {
        ctx.roundRect = function (rx, ry, rw, rh, radii) {
          var rr = Array.isArray(radii) ? Number(radii[0] || 0) : Number(radii || 0);
          var r = Math.max(0, Math.min(rr, Math.abs(rw) * 0.5, Math.abs(rh) * 0.5));
          ctx.moveTo(rx + r, ry);
          ctx.lineTo(rx + rw - r, ry);
          ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + r);
          ctx.lineTo(rx + rw, ry + rh - r);
          ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - r, ry + rh);
          ctx.lineTo(rx + r, ry + rh);
          ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - r);
          ctx.lineTo(rx, ry + r);
          ctx.quadraticCurveTo(rx, ry, rx + r, ry);
          ctx.closePath();
        };
      }
      if (typeof ctx.ellipse !== 'function') {
        ctx.ellipse = function (cx, cy, rx, ry, rot, startA, endA, ccw) {
          ctx.save();
          ctx.translate(cx, cy);
          if (rot) ctx.rotate(rot);
          ctx.scale(rx || 1, ry || 1);
          ctx.arc(0, 0, 1, startA || 0, endA === undefined ? Math.PI * 2 : endA, !!ccw);
          ctx.restore();
        };
      }
      return ctx;
    }
    if (origGetContext) {
      safeSet(cv, 'getContext', function (ctxType, attrs) {
        if (ctxType === '2d') {
          return patch2DContext(origGetContext('2d', attrs));
        }
        if (ctxType === 'webgl2') {
          if (cv.__dshWebGL2Ctx) return cv.__dshWebGL2Ctx;
          var gl2 = null;
          try { gl2 = origGetContext('webgl2', attrs); } catch (e) { gl2 = null; }
          if (!gl2 || typeof gl2.createVertexArray !== 'function') {
            var merged = {};
            if (attrs && typeof attrs === 'object') {
              for (var k in attrs) merged[k] = attrs[k];
            }
            merged.version = 2;
            try { gl2 = origGetContext('webgl', merged); } catch (e2) { gl2 = null; }
          }
          if (!gl2 || typeof gl2.createVertexArray !== 'function') {
            try {
              gl2 = origGetContext('webgl2', { alpha: false, depth: true, stencil: false, antialias: true });
            } catch (e3) { gl2 = null; }
          }
          if (!gl2 || typeof gl2.createVertexArray !== 'function') {
            try {
              gl2 = origGetContext('webgl', { alpha: false, depth: true, stencil: false, antialias: true, version: 2 });
            } catch (e4) { gl2 = null; }
          }
          if (gl2 && typeof gl2.createVertexArray === 'function') {
            cv.__dshWebGL2Ctx = gl2;
            return gl2;
          }
          return null;
        }
        return origGetContext(ctxType, attrs);
      });
    }

    safeSet(cv, 'getBoundingClientRect', function () {
      var w = isScreen ? (win.innerWidth || metrics.w) : (cv.width || 0);
      var h = isScreen ? (win.innerHeight || metrics.h) : (cv.height || 0);
      return { left: 0, top: 0, right: w, bottom: h, x: 0, y: 0, width: w, height: h };
    });
    safeSet(cv, 'focus', function () {});
    safeSet(cv, 'blur', function () {});
    safeSet(cv, 'setAttribute', function () {});
    safeSet(cv, 'removeAttribute', function () {});
    safeSet(cv, 'setPointerCapture', function () {});
    safeSet(cv, 'releasePointerCapture', function () {});

    // Isolate screenCanvas listeners from Simulator Electron DOM so touch/pointer events never double-fire.
    safeSet(cv, 'addEventListener', function (type, fn) {
      if (isScreen) addRegListener(canvasListeners, type, fn);
    });
    safeSet(cv, 'removeEventListener', function (type, fn) {
      if (isScreen) removeRegListener(canvasListeners, type, fn);
    });
    safeSet(cv, 'dispatchEvent', function (ev) {
      if (isScreen && ev && ev.type) emitReg(canvasListeners, ev.type, ev);
      return true;
    });

    if (isScreen) {
      try {
        Object.defineProperty(cv, 'clientWidth', { get: function () { return win.innerWidth || metrics.w; }, configurable: true });
        Object.defineProperty(cv, 'clientHeight', { get: function () { return win.innerHeight || metrics.h; }, configurable: true });
      } catch (e) { /* ignore */ }
    }
    return cv;
  }

  var screenCanvas = patchCanvas(wx.createCanvas(), true);
  safeSet(root, '__screenCanvas', screenCanvas);
  safeSet(root, 'canvas', screenCanvas);
  safeSet(win, '__screenCanvas', screenCanvas);
  safeSet(win, 'canvas', screenCanvas);

  var NativeImage = (typeof win.Image === 'function') ? win.Image : null;
  var inCreateWxImage = false;

  function createWxImage() {
    if (inCreateWxImage && NativeImage) return new NativeImage();
    inCreateWxImage = true;
    var img;
    try {
      img = wx.createImage();
    } finally {
      inCreateWxImage = false;
    }
    if (!img || img.__dshImgPatched) return img;
    img.__dshImgPatched = true;
    var extraLoad = [];
    var extraErr = [];
    var userOnload = null;
    var userOnerror = null;
    var nativeOnloadSet = false;
    var settled = false;

    function fireLoad(ev) {
      settled = true;
      try { img.complete = true; } catch (e) { /* ignore */ }
      try {
        if (!img.naturalWidth && img.width) img.naturalWidth = img.width;
        if (!img.naturalHeight && img.height) img.naturalHeight = img.height;
      } catch (e2) { /* ignore */ }
      if (typeof userOnload === 'function') userOnload.call(img, ev);
      var copy = extraLoad.slice();
      for (var i = 0; i < copy.length; i++) copy[i].call(img, ev);
    }
    function fireErr(ev) {
      settled = true;
      if (typeof userOnerror === 'function') userOnerror.call(img, ev);
      var copy = extraErr.slice();
      for (var i = 0; i < copy.length; i++) copy[i].call(img, ev);
    }

    var descLoad = Object.getOwnPropertyDescriptor(img, 'onload') ||
                   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(img) || {}, 'onload');
    var descErr  = Object.getOwnPropertyDescriptor(img, 'onerror') ||
                   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(img) || {}, 'onerror');

    if (descLoad && typeof descLoad.set === 'function') {
      descLoad.set.call(img, fireLoad);
      if (descErr && typeof descErr.set === 'function') descErr.set.call(img, fireErr);
      nativeOnloadSet = true;
      try {
        Object.defineProperty(img, 'onload', {
          configurable: true,
          get: function () { return userOnload; },
          set: function (fn) { userOnload = fn; }
        });
        Object.defineProperty(img, 'onerror', {
          configurable: true,
          get: function () { return userOnerror; },
          set: function (fn) { userOnerror = fn; }
        });
      } catch (e) {
        nativeOnloadSet = false;
      }
    }

    img.addEventListener = function (type, fn) {
      if (typeof fn !== 'function') return;
      if (type === 'load') {
        if (nativeOnloadSet) {
          extraLoad.push(fn);
        } else {
          var prev = img.onload;
          img.onload = function (ev) {
            settled = true;
            try { img.complete = true; } catch (e) { /* ignore */ }
            if (typeof prev === 'function') prev.call(img, ev);
            fn.call(img, ev);
          };
        }
      } else if (type === 'error') {
        if (nativeOnloadSet) {
          extraErr.push(fn);
        } else {
          var prevE = img.onerror;
          img.onerror = function (ev) {
            settled = true;
            if (typeof prevE === 'function') prevE.call(img, ev);
            fn.call(img, ev);
          };
        }
      }
    };
    img.removeEventListener = function (type, fn) {
      var arr = type === 'load' ? extraLoad : (type === 'error' ? extraErr : null);
      if (!arr) return;
      var idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    };
    if (typeof img.decode !== 'function') {
      img.decode = function () {
        if (settled || img.complete) return Promise.resolve();
        return new Promise(function (resolve, reject) {
          img.addEventListener('load', function () { resolve(); });
          img.addEventListener('error', function (e) { reject(e || new Error('image decode failed')); });
        });
      };
    }
    return img;
  }

  var WxImageCtor = function () { return createWxImage(); };
  safeSet(win, 'Image', WxImageCtor);
  safeSet(root, 'Image', WxImageCtor);
  if (screenCanvas && screenCanvas.constructor && screenCanvas.constructor !== Object) {
    safeSet(win, 'HTMLCanvasElement', screenCanvas.constructor);
    safeSet(root, 'HTMLCanvasElement', screenCanvas.constructor);
  }

  function createElementShim(origCreate, tag) {
    var t = String(tag || '').toLowerCase();
    if (t === 'canvas') return patchCanvas(wx.createCanvas(), false);
    if (t === 'img' || t === 'image') return createWxImage();
    if (origCreate) {
      try { return origCreate(tag); } catch (e) { /* fallback stub */ }
    }
    return {
      tagName: t.toUpperCase(),
      style: {},
      textContent: '',
      innerHTML: '',
      setAttribute: function () {},
      removeAttribute: function () {},
      addEventListener: function () {},
      removeEventListener: function () {},
      appendChild: function (ch) { return ch; },
      removeChild: function (ch) { return ch; },
      getContext: function () { return null; }
    };
  }

  var doc = win.document || root.document;
  if (!doc) {
    doc = {
      hidden: false,
      visibilityState: 'visible',
      documentElement: { style: {}, appendChild: function (ch) { return ch; }, removeChild: function (ch) { return ch; } },
      head: { appendChild: function (ch) { return ch; }, removeChild: function (ch) { return ch; } },
      body: { style: {}, appendChild: function (ch) { return ch; }, removeChild: function (ch) { return ch; } },
      getElementById: function (id) {
        return (id === 'game' || !id) ? screenCanvas : null;
      },
      createElement: function (tag) { return createElementShim(null, tag); },
      createElementNS: function (_ns, tag) { return createElementShim(null, tag); },
      addEventListener: function (type, fn) { addRegListener(docListeners, type, fn); },
      removeEventListener: function (type, fn) { removeRegListener(docListeners, type, fn); },
      dispatchEvent: function (ev) { if (ev && ev.type) emitReg(docListeners, ev.type, ev); return true; }
    };
    safeSet(win, 'document', doc);
    safeSet(root, 'document', doc);
  } else {
    var origById = doc.getElementById ? doc.getElementById.bind(doc) : null;
    var origCreate = doc.createElement ? doc.createElement.bind(doc) : null;
    var origCreateNS = doc.createElementNS ? doc.createElementNS.bind(doc) : null;
    safeSet(doc, 'getElementById', function (id) {
      if (id === 'game') return screenCanvas;
      return origById ? origById(id) : null;
    });
    safeSet(doc, 'createElement', function (tag) { return createElementShim(origCreate, tag); });
    safeSet(doc, 'createElementNS', function (ns, tag) {
      var t = String(tag || '').toLowerCase();
      if (t === 'canvas' || t === 'img' || t === 'image') return createElementShim(null, t);
      return origCreateNS ? origCreateNS(ns, tag) : createElementShim(origCreate, tag);
    });
    safeSet(doc, 'addEventListener', function (type, fn) { addRegListener(docListeners, type, fn); });
    safeSet(doc, 'removeEventListener', function (type, fn) { removeRegListener(docListeners, type, fn); });
  }

  var origWinAdd = (win.addEventListener && win.addEventListener !== addWinEvent) ? win.addEventListener.bind(win) : null;
  var origWinRem = (win.removeEventListener && win.removeEventListener !== remWinEvent) ? win.removeEventListener.bind(win) : null;
  function addWinEvent(type, fn, opts) {
    addRegListener(winListeners, type, fn);
    if (origWinAdd && (type === 'error' || type === 'unhandledrejection')) {
      try { origWinAdd(type, fn, opts); } catch (e) { /* ignore */ }
    }
  }
  function remWinEvent(type, fn, opts) {
    removeRegListener(winListeners, type, fn);
    if (origWinRem && (type === 'error' || type === 'unhandledrejection')) {
      try { origWinRem(type, fn, opts); } catch (e) { /* ignore */ }
    }
  }
  safeSet(win, 'addEventListener', addWinEvent);
  safeSet(win, 'removeEventListener', remWinEvent);
  if (root !== win) {
    safeSet(root, 'addEventListener', addWinEvent);
    safeSet(root, 'removeEventListener', remWinEvent);
  }

  function normalizeTouches(list) {
    if (!list || !list.length) return [];
    var out = new Array(list.length);
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var x = t.clientX !== undefined ? t.clientX : (t.pageX !== undefined ? t.pageX : t.x);
      var y = t.clientY !== undefined ? t.clientY : (t.pageY !== undefined ? t.pageY : t.y);
      out[i] = {
        identifier: t.identifier !== undefined ? t.identifier : i,
        clientX: x,
        clientY: y,
        pageX: x,
        pageY: y,
        target: screenCanvas
      };
    }
    return out;
  }

  function usesTouchEvents() {
    return hasRegListener(canvasListeners, 'touchstart') ||
           hasRegListener(docListeners, 'touchstart') ||
           hasRegListener(winListeners, 'touchstart');
  }

  function dispatchTouchAndPointer(touchType, pointerType, raw, isUp) {
    var touches = normalizeTouches(raw && raw.touches);
    var changed = normalizeTouches(raw && raw.changedTouches);
    if (!changed.length && touches.length) changed = touches;
    var stamp = (raw && raw.timeStamp) || win.performance.now();

    if (usesTouchEvents()) {
      var tev = {
        type: touchType,
        target: screenCanvas,
        currentTarget: screenCanvas,
        touches: touches,
        targetTouches: touches,
        changedTouches: changed,
        timeStamp: stamp,
        defaultPrevented: false,
        preventDefault: function () { this.defaultPrevented = true; },
        stopPropagation: function () {}
      };
      emitReg(canvasListeners, touchType, tev);
      emitReg(docListeners, touchType, tev);
      emitReg(winListeners, touchType, tev);
      return;
    }

    for (var i = 0; i < changed.length; i++) {
      var pt = changed[i];
      var stopped = false;
      var pev = {
        type: pointerType,
        pointerId: pt.identifier,
        pointerType: 'touch',
        isPrimary: i === 0,
        clientX: pt.clientX,
        clientY: pt.clientY,
        pageX: pt.pageX,
        pageY: pt.pageY,
        button: 0,
        buttons: isUp ? 0 : 1,
        width: 20,
        height: 20,
        pressure: isUp ? 0 : 0.5,
        target: screenCanvas,
        currentTarget: screenCanvas,
        timeStamp: stamp,
        defaultPrevented: false,
        preventDefault: function () { this.defaultPrevented = true; },
        stopPropagation: function () { stopped = true; }
      };
      emitReg(canvasListeners, pointerType, pev);
      if (!stopped) emitReg(docListeners, pointerType, pev);
      if (!stopped) emitReg(winListeners, pointerType, pev);
    }
  }

  if (typeof wx.onTouchStart === 'function') {
    wx.onTouchStart(function (res) { dispatchTouchAndPointer('touchstart', 'pointerdown', res, false); });
  }
  if (typeof wx.onTouchMove === 'function') {
    wx.onTouchMove(function (res) { dispatchTouchAndPointer('touchmove', 'pointermove', res, false); });
  }
  if (typeof wx.onTouchEnd === 'function') {
    wx.onTouchEnd(function (res) { dispatchTouchAndPointer('touchend', 'pointerup', res, true); });
  }
  if (typeof wx.onTouchCancel === 'function') {
    wx.onTouchCancel(function (res) { dispatchTouchAndPointer('touchcancel', 'pointercancel', res, true); });
  }

  if (typeof wx.onWindowResize === 'function') {
    wx.onWindowResize(function (res) {
      var next = readWinMetrics();
      var w = (res && res.windowWidth) || next.w;
      var h = (res && res.windowHeight) || next.h;
      safeSet(win, 'innerWidth', w);
      safeSet(win, 'innerHeight', h);
      safeSet(win, '__wxSafeArea', next.safeArea);
      if (root !== win) {
        safeSet(root, 'innerWidth', w);
        safeSet(root, 'innerHeight', h);
        safeSet(root, '__wxSafeArea', next.safeArea);
      }
      emitReg(winListeners, 'resize', { type: 'resize', target: win });
    });
  }
  if (typeof wx.onHide === 'function') {
    wx.onHide(function () {
      safeSet(doc, 'hidden', true);
      safeSet(doc, 'visibilityState', 'hidden');
      emitReg(docListeners, 'visibilitychange', { type: 'visibilitychange' });
      emitReg(winListeners, 'blur', { type: 'blur', target: win });
    });
  }
  if (typeof wx.onShow === 'function') {
    wx.onShow(function () {
      safeSet(doc, 'hidden', false);
      safeSet(doc, 'visibilityState', 'visible');
      emitReg(docListeners, 'visibilitychange', { type: 'visibilitychange' });
    });
  }
  if (typeof wx.onError === 'function') {
    wx.onError(function (err) {
      var msg = (typeof err === 'string') ? err : (err && err.message) || 'wx error';
      emitReg(winListeners, 'error', { type: 'error', message: msg, error: err });
    });
  }
})();
`;
}
function renderWxConfigSource(opts) {
  return `/**
 * WeChat Mini Game Operations & Zero-Interstitial IAA Monetization Config
 * Generated by @local/czm-dsh-game-studio for\u300A${opts.title}\u300B
 *
 * Pre-100 UV (Review & Launch Phase):
 *   Keep adUnitIds.default = '' and noAdFallbackMode = 'free'.
 *   All voluntary reward buttons grant "\u9996\u53D1\u9650\u514D" rewards cleanly with zero broken-ad popups.
 *
 * Post-100 UV (Traffic Host Enabled):
 *   Create a 6-15s Rewarded Video Ad in mp.weixin.qq.com -> \u6D41\u91CF\u4E3B -> \u5E7F\u544A\u7BA1\u7406,
 *   and paste its adunit-xxxxxxxxxxxxxxxx into adUnitIds.default below.
 */
module.exports = {
  adUnitIds: {
    default: ${JSON.stringify(opts.adUnitId)},
    revive: '',
    powerup: '',
    doubleCoins: '',
    unlockTheme: ''
  },
  // 'free' = instant free reward when adUnitId is empty (recommended for WeChat review)
  noAdFallbackMode: 'free',
  shareTitle: ${JSON.stringify(opts.shareTitle)},
  shareImageUrl: ${JSON.stringify(opts.shareImageUrl)},
  showBootSplash: true
};
`;
}
function renderEntryGameJs(opts) {
  return `/**
 * WeChat Mini Game Entry Point \u2014 generated by @local/czm-dsh-game-studio
 */
var root = (typeof GameGlobal !== 'undefined') ? GameGlobal : ((typeof window !== 'undefined') ? window : globalThis);
var win = root.window || root;

var __bootModalShown = false;
function __showBootError(prefix, err) {
  var msg = prefix + ': ' + ((err && err.message) || err || 'unknown');
  try { console.error('[wx-game-boot]', err); } catch (e) { /* ignore */ }
  if (!__bootModalShown && typeof wx !== 'undefined' && wx && typeof wx.showModal === 'function') {
    __bootModalShown = true;
    try {
      wx.showModal({ title: '\u542F\u52A8\u5F02\u5E38\u8BCA\u65AD', content: String(msg).slice(0, 300), showCancel: false });
    } catch (e2) { /* ignore */ }
  }
}

if (typeof wx !== 'undefined' && wx && typeof wx.onError === 'function') {
  wx.onError(function (err) {
    if (!win.__dshWxBootOk) __showBootError('\u8FD0\u884C\u65F6\u5F02\u5E38', err);
  });
}

try {
  require('./weapp-adapter.js');
  win = root.window || root;
${opts.usesThree ? "  require('./js/three.js');\n" : ""}  require('./js/game-assets.js');

  var wxConfig = require('./wx-config.js') || {};
  win.GAME = win.GAME || {};
  win.GAME.isWeChatMiniGame = true;
  win.GAME.wxConfig = wxConfig;
  win.GAME.adUnitIds = wxConfig.adUnitIds || {};
  win.GAME.safeArea = win.__wxSafeArea || null;

  // Singleton RewardedVideoAd helper (zero-interstitial IAA; auto-free before 100 UV)
  var __rewardAds = {};
  var __activeAdClose = null;
  var __activeAdError = null;
  win.GAME.watchRewardedAd = function (slotOrCb, maybeCb) {
    var slot = typeof slotOrCb === 'string' ? slotOrCb : 'default';
    var onReward = typeof slotOrCb === 'function' ? slotOrCb : maybeCb;
    var ids = wxConfig.adUnitIds || {};
    var unitId = (ids[slot] && String(ids[slot]).trim()) || (ids.default && String(ids.default).trim()) || '';
    if (!unitId || typeof wx === 'undefined' || typeof wx.createRewardedVideoAd !== 'function') {
      if ((wxConfig.noAdFallbackMode || 'free') === 'free') {
        if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
          try { wx.showToast({ title: '\u9996\u53D1\u9650\u514D\u5DF2\u53D1\u653E', icon: 'none', duration: 1200 }); } catch (_e) {}
        }
        if (typeof onReward === 'function') onReward({ mode: 'free', slot: slot });
        return Promise.resolve(true);
      }
      return Promise.resolve(false);
    }
    var ad = __rewardAds[unitId];
    if (!ad) {
      ad = wx.createRewardedVideoAd({ adUnitId: unitId });
      __rewardAds[unitId] = ad;
    }
    if (__activeAdClose && typeof ad.offClose === 'function') ad.offClose(__activeAdClose);
    if (__activeAdError && typeof ad.offError === 'function') ad.offError(__activeAdError);

    return new Promise(function (resolve) {
      var settled = false;
      __activeAdClose = function (res) {
        if (settled) return;
        settled = true;
        if (!res || res.isEnded) {
          if (typeof onReward === 'function') onReward({ mode: 'ad', slot: slot });
          resolve(true);
        } else {
          resolve(false);
        }
      };
      __activeAdError = function () {
        if (settled) return;
        settled = true;
        if (typeof wx.showToast === 'function') {
          try { wx.showToast({ title: '\u5E7F\u544A\u6682\u672A\u5C31\u7EEA\uFF0C\u672C\u6B21\u76F4\u63A5\u53D1\u653E', icon: 'none', duration: 1400 }); } catch (_e) {}
        }
        if (typeof onReward === 'function') onReward({ mode: 'fallback', slot: slot });
        resolve(true);
      };
      ad.onClose(__activeAdClose);
      ad.onError(__activeAdError);
      ad.show().catch(function () {
        ad.load().then(function () { return ad.show(); }).catch(__activeAdError);
      });
    });
  };
  root.GAME = win.GAME;

  if (typeof wx !== 'undefined' && wx) {
    try {
      if (typeof wx.showShareMenu === 'function') {
        wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] });
      }
      var buildSharePayload = function () {
        var payload = {
          title: wxConfig.shareTitle || ${JSON.stringify(opts.defaultShareTitle)},
          imageUrl: wxConfig.shareImageUrl || ${JSON.stringify(opts.defaultShareImage)}
        };
        try {
          if (typeof win.__wxSharePayload === 'function') {
            var custom = win.__wxSharePayload();
            if (custom && typeof custom === 'object') {
              if (custom.title) payload.title = String(custom.title);
              if (custom.imageUrl) payload.imageUrl = String(custom.imageUrl);
            }
          }
        } catch (_e) {}
        return payload;
      };
      if (typeof wx.onShareAppMessage === 'function') wx.onShareAppMessage(buildSharePayload);
      if (typeof wx.onShareTimeline === 'function') wx.onShareTimeline(buildSharePayload);
    } catch (_e2) {}
  }

  require('./js/core-game.js');
  win.__dshWxBootOk = true;
} catch (bootErr) {
  __showBootError('\u521D\u59CB\u5316\u5931\u8D25', bootErr);
}
`;
}
function renderSubmissionDraft(manifest, appid) {
  const title = manifest.title;
  const orientationZh = manifest.orientation === "landscape" ? "\u6A2A\u5C4F" : "\u7AD6\u5C4F";
  return `# \u300A${title}\u300B\u5FAE\u4FE1\u5C0F\u6E38\u620F\u63D0\u5BA1\u4E0E\u8D44\u8D28\u5BA1\u6838\u6750\u6599\u8349\u6848

> \u7531 \`@local/czm-dsh-game-studio\` \u81EA\u52A8\u751F\u6210\u3002\u63D0\u4EA4\u81F3 \`mp.weixin.qq.com\` \u524D\u8BF7\u5BF9\u7167\u6E38\u620F\u5185\u5B9E\u9645\u6587\u6848\u505A\u6700\u7EC8\u6838\u5BF9\u3002

## \u4E00\u3001\u57FA\u7840\u4FE1\u606F\u6838\u5BF9
- **\u6E38\u620F\u540D\u79F0**\uFF1A\`${title}\`\uFF08\u987B\u4FDD\u8BC1\u540E\u53F0\u6CE8\u518C\u540D\u3001\u8F6F\u8457/\u81EA\u5BA1\u62A5\u544A\u3001\u542F\u52A8\u9875\u53CA\u4E3B\u754C\u9762\u6807\u9898**\u4E00\u5B57\u4E0D\u5DEE**\uFF0C\u7EAF\u7B80\u4F53\u4E2D\u6587\uFF09
- **AppID**\uFF1A\`${appid}\`
- **\u5C4F\u5E55\u65B9\u5411**\uFF1A${orientationZh}\uFF08\`game.json\` -> \`deviceOrientation: "${manifest.orientation ?? "portrait"}"\`\uFF09
- **\u670D\u52A1\u7C7B\u76EE**\uFF1A\`\u6E38\u620F > \u4F11\u95F2\u6E38\u620F\`
- **\u7F51\u7EDC\u8FDE\u63A5**\uFF1A\u9009\u62E9 **\`\u5355\u673A\u6E38\u620F\`**\uFF08\u672C\u5730\u6784\u5EFA\u4E0D\u91C7\u96C6\u624B\u673A\u53F7\u3001\u76F8\u518C\u6216\u5B9A\u4F4D\u6743\u9650\uFF09

## \u4E8C\u3001\u5C0F\u7A0B\u5E8F\u4ECB\u7ECD\u4E0E\u7248\u672C\u66F4\u65B0\u8BF4\u660E\uFF08\u53EF\u76F4\u63A5\u590D\u5236\uFF09
- **\u5C0F\u7A0B\u5E8F\u4ECB\u7ECD\uFF08<=120\u5B57\uFF09**\uFF1A
  > \u300A${title}\u300B\u662F\u4E00\u6B3E\u8F7B\u677E\u4E0A\u624B\u7684\u539F\u521B${orientationZh}\u4F11\u95F2\u5C0F\u6E38\u620F\u3002\u70B9\u6309\u6ED1\u52A8\u5373\u53EF\u968F\u65F6\u5F00\u5C40\uFF0C\u5355\u5C40\u8282\u594F\u660E\u5FEB\uFF0C\u9002\u5408\u788E\u7247\u65F6\u95F4\u653E\u677E\u4F53\u9A8C\u3002
- **\u7248\u672C\u66F4\u65B0\u8BF4\u660E\uFF08\u63D0\u4EA4\u5BA1\u6838\u7528\uFF0C\u52FF\u5199 git \u65E5\u5FD7\u6216\u82F1\u6587\u672F\u8BED\uFF09**\uFF1A
  > 1.\u300A${title}\u300B\u9996\u4E2A\u6B63\u5F0F\u7248\u672C\uFF0C\u63D0\u4F9B\u5B8C\u6574\u6838\u5FC3\u5173\u5361\u4E0E\u6D41\u7545\u89E6\u63A7\u64CD\u4F5C\u4F53\u9A8C\uFF1B
  > 2. \u4F18\u5316\u53F3\u4E0A\u89D2\u5FAE\u4FE1\u80F6\u56CA\u5B89\u5168\u533A\u6392\u7248\u4E0E\u591A\u673A\u578B\u5C4F\u5E55\u9002\u914D\uFF1B
  > 3. \u5B8C\u5584\u97F3\u6548\u9707\u52A8\u8BBE\u7F6E\u5F00\u5173\u4E0E\u5065\u5EB7\u6E38\u620F\u5FE0\u544A\u63D0\u793A\u3002

## \u4E09\u3001\u5FAE\u4FE1\u300C\u8D44\u8D28\u5BA1\u6838\u300D\u4E94\u5927\u7CFB\u7EDF\u529F\u80FD\u8BF4\u660E\u6A21\u677F
1. **\u8D27\u5E01\u7CFB\u7EDF**\uFF1A\u6E38\u620F\u5185\u4EC5\u8BBE\u5C40\u5185\u95EF\u5173/\u7ED3\u7B97\u4EA7\u51FA\u7684\u865A\u62DF\u79EF\u5206\u6216\u4EE3\u5E01\uFF0C\u4EC5\u53EF\u901A\u8FC7\u6B63\u5E38\u6E38\u73A9\u5173\u5361\u4E0E\u6BCF\u65E5\u7B7E\u5230\u514D\u8D39\u83B7\u53D6\uFF0C\u4E0D\u652F\u6301\u4EFB\u4F55\u4EBA\u6C11\u5E01\u5145\u503C\u8D2D\u4E70\u6216\u53CD\u5411\u5151\u6362\u3002
2. **\u9053\u5177\u7CFB\u7EDF**\uFF1A\u6E38\u620F\u5185\u8F85\u52A9\u9053\u5177\u4EC5\u7528\u4E8E\u5355\u5C40\u89E3\u56F4\u6216\u589E\u76CA\uFF0C\u5747\u901A\u8FC7\u5C40\u5185\u6E38\u73A9\u4EA7\u51FA\u6216\u514D\u8D39\u83B7\u53D6\uFF0C\u65E0\u73B0\u91D1\u4ED8\u8D39\u9053\u5177\u3002
3. **\u8BBE\u7F6E\u7CFB\u7EDF**\uFF1A\u652F\u6301\u73A9\u5BB6\u968F\u65F6\u72EC\u7ACB\u5F00\u542F\u6216\u5173\u95ED\u80CC\u666F\u97F3\u4E50\u3001\u64CD\u4F5C\u97F3\u6548\u4E0E\u89E6\u611F\u9707\u52A8\u53CD\u9988\uFF0C\u5E76\u63D0\u4F9B\u91CD\u65B0\u5F00\u59CB\u4E0E\u8FD4\u56DE\u4E3B\u754C\u9762\u5165\u53E3\u3002
4. **\u5546\u57CE/\u5DE5\u574A\u7CFB\u7EDF**\uFF08*\u8BF7\u5C06\u540D\u79F0\u6539\u4E3A\u6E38\u620F\u5185\u5B9E\u9645\u5165\u53E3\u540D*\uFF09\uFF1A\u4EC5\u6D88\u8017\u6E38\u73A9\u514D\u8D39\u4EA7\u51FA\u7684\u865A\u62DF\u4EE3\u5E01\u89E3\u9501\u5916\u89C2/\u56FE\u9274\u3002\u82E5\u542B\u968F\u673A\u62BD\u53D6\u673A\u5236\uFF0C\u987B\u5728\u754C\u9762\u4E0E\u672C\u8BF4\u660E\u4E2D\u660E\u786E\u516C\u793A\u5404\u54C1\u8D28\u62BD\u53D6\u6982\u7387\uFF0C\u4E14\u58F0\u660E\u672A\u5F00\u901A\u4EFB\u4F55\u73B0\u91D1\u5145\u503C\u5165\u53E3\u3002
5. **\u81EA\u5B9A\u4E49\u7CFB\u7EDF**\uFF1A\u7EAF\u672C\u5730\u5355\u673A\u95EF\u5173\u73A9\u6CD5\uFF0C\u65E0\u73A9\u5BB6\u81EA\u7531\u8F93\u5165\u6635\u79F0\u7B7E\u540D\u3001\u65E0\u516C\u5C4F\u804A\u5929\u3001\u65E0\u81EA\u5B9A\u4E49\u56FE\u7247\u4E0A\u4F20\u7B49 UGC \u5185\u5BB9\u3002

## \u56DB\u3001\u5173\u952E\u622A\u56FE\u907F\u5751\u6E05\u5355\uFF08\u5B9E\u6D4B\u5FC5\u67E5\uFF09
- **\u56FE 01\uFF08\u542F\u52A8\u9875\u9002\u9F84\u63D0\u793A\uFF09**\uFF1A**\u5FC5\u987B\u622A\u53D6\u5FAE\u4FE1\u539F\u751F\u542F\u52A8\u9875\u81EA\u5E26\u7684\u5B98\u65B9\u7EFF\u8272 \`CADPA 8+ / 12+\` \u9002\u9F84\u89D2\u6807**\uFF0C\u4E25\u7981\u5728 Canvas \u5185\u81EA\u7ED8\u975E\u6807\u51C6\u7EFF\u8272\u9002\u9F84\u80F6\u56CA\uFF08\u4F1A\u88AB\u5224\u5B9A\u6837\u5F0F\u4E0D\u89C4\u8303\u6253\u56DE\uFF09\u3002
- **\u53F3\u4E0A\u89D2\u80F6\u56CA\u907F\u8BA9**\uFF1A\u6240\u6709\u53F3\u4E0A\u89D2\u5206\u6570\u3001\u8BA1\u65F6\u5668\u3001\u8BBE\u7F6E\u6309\u94AE\u9876\u90E8\u987B\u4F4E\u4E8E \`y = 88px\`\uFF08\u7AD6\u5C4F\uFF09\uFF0C\u8FD0\u884C \`game_studio_playtest({ path, platform: "wechat" })\` \u53EF\u76F4\u63A5\u9884\u89C8\u80F6\u56CA\u53E0\u5C42\u622A\u56FE\u3002
- **\u65E0\u6B7B\u94FE\u5E7F\u544A\u6309\u94AE**\uFF1A\u6D41\u91CF\u4E3B\u6EE1 100 UV \u5F00\u901A\u524D\uFF0C\u4FDD\u6301 \`wx-config.js\` \u4E2D \`adUnitIds.default: ""\` \u4E0E \`noAdFallbackMode: "free"\`\uFF0C\u675C\u7EDD\u201C\u5E7F\u544A\u52A0\u8F7D\u5931\u8D25\u201D\u5F39\u7A97\u5BFC\u81F4\u5BA1\u6838\u9A73\u56DE\u3002
`;
}
async function exportWechatProject(dir, options = {}) {
  const manifest = await loadManifest(dir);
  const ledger = await loadLedger(dir);
  const build = await buildProject(dir, "Exported WeChat Mini Game");
  await writeState(dir, build);
  const outDir = options.outDir ?? join14(dir, "wx-minigame");
  const wxJsDir = join14(outDir, "js");
  const wxImgDir = join14(outDir, "images");
  await mkdir8(wxJsDir, { recursive: true });
  await mkdir8(wxImgDir, { recursive: true });
  const projectCfgPath = join14(outDir, "project.config.json");
  let existingCfg;
  if (await fileExists(projectCfgPath)) {
    existingCfg = await readJson(projectCfgPath).catch(() => void 0);
  }
  const appid = validateAppId(
    options.appid ?? (typeof existingCfg?.appid === "string" && existingCfg.appid.trim() ? existingCfg.appid : "touristappid")
  );
  const prevStudioManifestPath = join14(outDir, STUDIO_WX_MANIFEST);
  const prevStudio = await readJson(prevStudioManifestPath).catch(
    () => ({ schema: 1, managedImages: [], managedAudio: [] })
  );
  const usesThree = (manifest.runtime ?? []).includes("three");
  const wxSlots = {};
  const wxAssets = {};
  const svgQueue = [];
  const nextManagedImages = /* @__PURE__ */ new Set();
  const warnings = [];
  for (const [slot, spec] of Object.entries(manifest.slots)) {
    const entry = ledger.assets[slot];
    const isCustom = entry !== void 0 && entry.source !== "template";
    wxSlots[slot] = { tile: spec.tile === true, custom: isCustom };
    const shouldExportImage = usesThree ? isCustom : true;
    if (!shouldExportImage) continue;
    const srcFile = join14(dir, spec.file);
    let raw;
    try {
      raw = await readFile12(srcFile);
    } catch {
      throw new StudioError(`Asset for slot "${slot}" is missing: ${spec.file}`, "MISSING_ASSET");
    }
    const ext = extname5(spec.file).toLowerCase();
    if (ext === ".svg" && options.rasterizeSvg !== false) {
      svgQueue.push({ slot, spec, svgData: raw });
    } else {
      mimeOf(spec.file);
      const fileName = `${slot}${ext}`;
      await writeFileAtomic(join14(wxImgDir, fileName), raw);
      wxAssets[slot] = `images/${fileName}`;
      nextManagedImages.add(fileName);
    }
  }
  if (svgQueue.length > 0) {
    const { pngs, fallbackReason } = await rasterizeSvgsToPng(
      svgQueue.map((item) => ({ slot: item.slot, svgData: item.svgData, size: item.spec.size })),
      options.signal
    );
    for (const item of svgQueue) {
      const png = pngs.get(item.slot);
      if (png) {
        const fileName = `${item.slot}.png`;
        await writeFileAtomic(join14(wxImgDir, fileName), png);
        wxAssets[item.slot] = `images/${fileName}`;
        nextManagedImages.add(fileName);
      } else {
        const fileName = `${item.slot}.svg`;
        await writeFileAtomic(join14(wxImgDir, fileName), item.svgData);
        wxAssets[item.slot] = `images/${fileName}`;
        nextManagedImages.add(fileName);
      }
    }
    if (pngs.size < svgQueue.length && fallbackReason) {
      warnings.push(`Could not rasterize SVG slots to PNG (${fallbackReason}); copied raw .svg files as fallback.`);
    }
  }
  for (const oldImg of prevStudio.managedImages) {
    if (!nextManagedImages.has(oldImg)) {
      await rm8(join14(wxImgDir, oldImg), { force: true }).catch(() => {
      });
    }
  }
  let defaultShareImage = "images/share-cover.png";
  if (await fileExists(join14(wxImgDir, "share-cover.png"))) {
    defaultShareImage = "images/share-cover.png";
  } else if (await fileExists(join14(wxImgDir, "share-cover.jpg"))) {
    defaultShareImage = "images/share-cover.jpg";
  } else if (await fileExists(paths.cover(dir))) {
    await copyFile4(paths.cover(dir), join14(wxImgDir, "share-cover.jpg"));
    defaultShareImage = "images/share-cover.jpg";
  }
  const bgmCfgPath = join14(dir, "assets", "bgm-tracks.json");
  let bgmSpecs = [];
  if (await fileExists(bgmCfgPath)) {
    const parsed = await readJson(bgmCfgPath).catch(() => null);
    if (Array.isArray(parsed)) {
      bgmSpecs = parsed.filter((t) => Boolean(t && typeof t === "object" && typeof t.file === "string"));
    }
  } else if (await fileExists(join14(dir, "assets", "bgm.mp3"))) {
    bgmSpecs = [{ id: "default", name: `${manifest.title}\u539F\u58F0`, file: "bgm.mp3" }];
  }
  const wxAudioDir = join14(outDir, "audio");
  const wxBgmTracks = [];
  const nextManagedAudio = /* @__PURE__ */ new Set();
  for (const spec of bgmSpecs) {
    const baseName = basename5(spec.file);
    const srcMp3 = join14(dir, "assets", baseName);
    if (!await fileExists(srcMp3)) continue;
    await mkdir8(wxAudioDir, { recursive: true });
    await copyFile4(srcMp3, join14(wxAudioDir, baseName));
    nextManagedAudio.add(baseName);
    wxBgmTracks.push({
      id: String(spec.id ?? baseName),
      name: String(spec.name ?? "\u539F\u521B\u914D\u4E50"),
      sub: String(spec.sub ?? ""),
      src: `audio/${baseName}`
    });
  }
  for (const oldAudio of prevStudio.managedAudio) {
    if (!nextManagedAudio.has(oldAudio)) {
      await rm8(join14(wxAudioDir, oldAudio), { force: true }).catch(() => {
      });
    }
  }
  if (wxBgmTracks.length > 0) {
    wxAssets.bgm = wxBgmTracks[0].src;
  }
  const threeOutPath = join14(wxJsDir, "three.js");
  if (usesThree) {
    const threeSrc = await readRuntimeScript("three");
    await writeFileAtomic(threeOutPath, `${WX_SANDBOX_PREAMBLE}${threeSrc}
__wxRoot.THREE = window.THREE;
`);
  } else if (await fileExists(threeOutPath)) {
    await rm8(threeOutPath, { force: true }).catch(() => {
    });
  }
  const gamePayload = {
    title: manifest.title,
    rules: manifest.rules,
    ...wxBgmTracks.length > 0 ? { bgmTitle: wxBgmTracks[0].name, bgmTracks: wxBgmTracks } : {},
    slots: wxSlots,
    assets: wxAssets
  };
  const gameAssetsJs = [
    WX_SANDBOX_PREAMBLE,
    `window.GAME = Object.assign(window.GAME || {}, ${JSON.stringify(gamePayload, null, 2)});`,
    "__wxRoot.GAME = window.GAME;",
    ""
  ].join("\n");
  await writeFileAtomic(join14(wxJsDir, "game-assets.js"), gameAssetsJs);
  const coreGameSrc = await readFile12(paths.code(dir), "utf8");
  const wxCoreGameJs = `${WX_SANDBOX_PREAMBLE}${usesThree ? "var THREE = __wxRoot.THREE || window.THREE;\n" : ""}${coreGameSrc}
`;
  await writeFileAtomic(join14(wxJsDir, "core-game.js"), wxCoreGameJs);
  await writeFileAtomic(join14(outDir, "weapp-adapter.js"), renderWeappAdapterSource());
  const defaultShareTitle = `\u5FEB\u6765\u73A9\u300A${manifest.title}\u300B\uFF0C\u770B\u4F60\u80FD\u62FF\u591A\u5C11\u5206\uFF01`;
  await writeFileAtomic(
    join14(outDir, "game.js"),
    renderEntryGameJs({ usesThree, defaultShareTitle, defaultShareImage })
  );
  const wxConfigPath = join14(outDir, "wx-config.js");
  if (options.overwriteConfig === true || !await fileExists(wxConfigPath)) {
    await writeFileAtomic(
      wxConfigPath,
      renderWxConfigSource({
        title: manifest.title,
        shareTitle: options.shareTitle ?? defaultShareTitle,
        adUnitId: options.adUnitId ?? "",
        shareImageUrl: defaultShareImage
      })
    );
  }
  const orientation = manifest.orientation === "landscape" ? "landscape" : "portrait";
  await writeJson(join14(outDir, "game.json"), {
    deviceOrientation: orientation,
    showStatusBar: false
  });
  const projectConfig = {
    description: `${manifest.title} \u2014 WeChat Mini Game exported by czm-dsh-game-studio`,
    setting: {
      urlCheck: true,
      es6: false,
      enhance: false,
      minified: true,
      uglifyFileName: false,
      enhanceWithBabel: false,
      ...existingCfg?.setting && typeof existingCfg.setting === "object" ? existingCfg.setting : {}
    },
    compileType: "game",
    libVersion: typeof existingCfg?.libVersion === "string" ? existingCfg.libVersion : "3.5.8",
    appid,
    projectname: basename5(dir),
    condition: {},
    packOptions: {
      ignore: [
        { type: "file", value: STUDIO_WX_MANIFEST },
        { type: "file", value: SUBMISSION_DRAFT_FILE },
        { type: "glob", value: "**/*.md" }
      ]
    }
  };
  await writeJson(projectCfgPath, projectConfig);
  const studioWxManifest = {
    schema: 1,
    managedImages: [...nextManagedImages].sort(),
    managedAudio: [...nextManagedAudio].sort()
  };
  await writeJson(prevStudioManifestPath, studioWxManifest);
  const draftPath = join14(outDir, SUBMISSION_DRAFT_FILE);
  await writeFileAtomic(draftPath, renderSubmissionDraft(manifest, appid));
  warnings.push(...auditGameForWechat(manifest, coreGameSrc, appid));
  const { total: packageBytes, breakdown } = await measureUploadablePackage(outDir);
  const budgetPercent = Math.round(packageBytes / WX_MAIN_PACKAGE_LIMIT_BYTES * 1e3) / 10;
  if (packageBytes > WX_MAIN_PACKAGE_LIMIT_BYTES) {
    throw new StudioError(
      `WeChat Mini Game main package is ${(packageBytes / 1048576).toFixed(2)} MB (${packageBytes.toLocaleString()} B), exceeding WeChat's 4.00 MB limit (code ${(breakdown.codeBytes / 1024).toFixed(0)} KB, images ${(breakdown.imageBytes / 1024).toFixed(0)} KB, audio ${(breakdown.audioBytes / 1024).toFixed(0)} KB). Shrink PNG/MP3 assets or move heavy media to a WeChat subpackage / CDN.`,
      "WX_PACKAGE_TOO_LARGE"
    );
  }
  return {
    project: dir,
    outDir,
    appid,
    title: manifest.title,
    orientation,
    buildId: build.buildId,
    packageBytes,
    limitBytes: WX_MAIN_PACKAGE_LIMIT_BYTES,
    budgetPercent,
    breakdown,
    syncedImages: [...nextManagedImages].sort(),
    syncedAudio: [...nextManagedAudio].sort(),
    submissionDraft: draftPath,
    warnings
  };
}
function findWechatCli(configuredPath) {
  if (configuredPath) {
    if (!existsSync(configuredPath)) return null;
    const lower = basename5(configuredPath).toLowerCase();
    return { bin: configuredPath, flavor: lower.includes("wechatide") ? "wechatide" : "devtools-cli" };
  }
  const wechatIdePaths = process.platform === "darwin" ? ["/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide"] : process.platform === "win32" ? [
    "C:\\Program Files (x86)\\Tencent\\\u5FAE\u4FE1web\u5F00\u53D1\u8005\u5DE5\u5177\\wechatide.bat",
    "C:\\Program Files\\Tencent\\\u5FAE\u4FE1web\u5F00\u53D1\u8005\u5DE5\u5177\\wechatide.bat"
  ] : [];
  for (const bin of wechatIdePaths) {
    if (existsSync(bin)) return { bin, flavor: "wechatide" };
  }
  for (const bin of ["wechatide", "/opt/homebrew/bin/wechatide", "/usr/local/bin/wechatide"]) {
    const check = spawnSync(bin, ["--help"], { stdio: "ignore", timeout: 4e3 });
    if (check.status === 0) return { bin, flavor: "wechatide" };
  }
  const devToolsCandidates = process.platform === "darwin" ? ["/Applications/wechatwebdevtools.app/Contents/MacOS/cli"] : process.platform === "win32" ? [
    "C:\\Program Files (x86)\\Tencent\\\u5FAE\u4FE1web\u5F00\u53D1\u8005\u5DE5\u5177\\cli.bat",
    "C:\\Program Files\\Tencent\\\u5FAE\u4FE1web\u5F00\u53D1\u8005\u5DE5\u5177\\cli.bat"
  ] : [];
  for (const bin of devToolsCandidates) {
    if (existsSync(bin)) return { bin, flavor: "devtools-cli" };
  }
  return null;
}
var NO_WECHAT_CLI_HINT = "Install WeChat DevTools (`https://developers.weixin.qq.com/minigame/dev/devtools/download.html`) and turn on Settings \u2192 Security \u2192 Service Port, or open the exported `wx-minigame/` folder directly inside WeChat DevTools and click Upload.";
async function uploadWechatProject(dir, options) {
  const outDir = options.outDir ?? join14(dir, "wx-minigame");
  const cfgPath = join14(outDir, "project.config.json");
  if (!await fileExists(cfgPath)) {
    throw new StudioError(
      `No exported WeChat Mini Game found at ${outDir}. Call game_studio_export_wechat first.`,
      "WX_NOT_EXPORTED"
    );
  }
  const version = String(options.version ?? "").trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new StudioError(`version must be a clean semver string such as "1.0.0" (got "${options.version}")`, "WX_BAD_VERSION");
  }
  const manifest = await loadManifest(dir);
  const cfg = await readJson(cfgPath);
  if (options.appid !== void 0 && options.appid.trim() !== "") {
    cfg.appid = validateAppId(options.appid);
    await writeJson(cfgPath, cfg);
  }
  const appid = String(cfg.appid ?? "").trim();
  if (!appid || appid === "touristappid") {
    throw new StudioError(
      'Cannot upload to WeChat with placeholder AppID "touristappid". Pass your real WeChat Mini Game `appid` (e.g. "wx1234567890abcdef").',
      "WX_BAD_APPID"
    );
  }
  const warnings = [];
  const desc = (options.desc?.trim() || `\u300A${manifest.title}\u300Bv${version} \u4F53\u9A8C\u4F18\u5316\u4E0E\u73A9\u6CD5\u66F4\u65B0`).slice(0, 200);
  if (/\b(?:feat|fix|chore|refactor|merge|commit)\s*[:(]/iu.test(desc)) {
    warnings.push("Release description looks like git commit jargon; WeChat reviewers read this field, so prefer player-facing Chinese.");
  }
  const { total: packageBytes } = await measureUploadablePackage(outDir);
  if (packageBytes > WX_MAIN_PACKAGE_LIMIT_BYTES) {
    throw new StudioError(
      `WeChat package is ${(packageBytes / 1048576).toFixed(2)} MB, exceeding the 4.00 MB limit.`,
      "WX_PACKAGE_TOO_LARGE"
    );
  }
  const cliInfo = findWechatCli(options.cliPath);
  if (!cliInfo) {
    throw new StudioError(`WeChat DevTools CLI not found on this computer. ${NO_WECHAT_CLI_HINT}`, "NO_WECHAT_CLI");
  }
  const cliArgs = cliInfo.flavor === "wechatide" ? options.confirmToken ? ["-c", "czm-dsh-game-studio", "polling_task_result", "--task-id", options.confirmToken] : [
    "-c",
    "czm-dsh-game-studio",
    "upload",
    "--project",
    outDir,
    "--upload-version",
    version,
    "--desc",
    desc
  ] : [
    "upload",
    "--project",
    outDir,
    "-v",
    version,
    "-d",
    desc
  ];
  const runResult = await new Promise((resolveRun, rejectRun) => {
    const child = spawn4(cliInfo.bin, cliArgs, {
      cwd: outDir,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      rejectRun(new StudioError("WeChat CLI upload timed out after 90 seconds.", "WX_UPLOAD_TIMEOUT"));
    }, 9e4);
    const onAbort = () => {
      clearTimeout(timer);
      child.kill("SIGTERM");
      rejectRun(new StudioError("WeChat CLI upload cancelled.", "CANCELLED"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      rejectRun(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolveRun({ code, stdout, stderr });
    });
  });
  const combined = `${runResult.stdout}
${runResult.stderr}`.trim();
  const tokenMatch = combined.match(/\b(confirmation_upload_[0-9a-zA-Z-]+)\b/u);
  if (tokenMatch && (!options.confirmToken || /\bpending\b|\bwaiting\b|待确认/iu.test(combined))) {
    return {
      project: dir,
      outDir,
      appid,
      version,
      desc,
      cli: cliInfo.bin,
      flavor: cliInfo.flavor,
      status: "confirmation_required",
      confirmationToken: tokenMatch[1],
      packageBytes,
      warnings,
      output: combined.slice(0, 2e3),
      next: `WeChat DevTools opened a confirmation dialog on this computer: ask the user to click Confirm in WeChat DevTools, then call game_studio_upload_wechat again with confirmToken: "${tokenMatch[1]}".`
    };
  }
  if (runResult.code !== 0) {
    throw new StudioError(
      `WeChat CLI upload failed (exit ${runResult.code}): ${combined.slice(0, 800) || "no output"}. Ensure WeChat DevTools is signed in and Settings \u2192 Security \u2192 Service Port is enabled.`,
      "WX_UPLOAD_FAILED"
    );
  }
  return {
    project: dir,
    outDir,
    appid,
    version,
    desc,
    cli: cliInfo.bin,
    flavor: cliInfo.flavor,
    status: "uploaded",
    packageBytes,
    warnings,
    output: combined.slice(0, 2e3),
    next: "Open https://mp.weixin.qq.com \u2192 \u7BA1\u7406 \u2192 \u7248\u672C\u7BA1\u7406, select this uploaded version as \u4F53\u9A8C\u7248 to generate the QR code, or click \u63D0\u4EA4\u5BA1\u6838."
  };
}

// src/providers/openai.ts
import { EnvHttpProxyAgent, FormData, fetch as proxyFetch } from "undici";
var OPENAI_DEFAULT_MODEL = "gpt-image-2.5-flare";
var agent;
function proxyVariable() {
  return ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].find((name2) => (process.env[name2] ?? "").length > 0);
}
var TRANSIENT = /* @__PURE__ */ new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);
var RETRY_DELAY_MS = 1500;
function networkHint(base, code, retried) {
  const proxy = proxyVariable();
  const again = retried ? ", also on a second try" : "";
  if (proxy !== void 0) {
    return `Could not reach the image service at ${base} through the proxy in ${proxy} (${code}${again}). The proxy or the network dropped the connection; nothing was generated, so trying again in a moment is safe.`;
  }
  const allProxy = ["ALL_PROXY", "all_proxy"].some((name2) => (process.env[name2] ?? "").length > 0);
  return `Could not reach the image service at ${base} (${code}${again}). ` + (allProxy ? "ALL_PROXY is not used for this request; if this network needs a proxy, start DSH with HTTPS_PROXY set." : "If this network needs a proxy, start DSH with HTTPS_PROXY set.");
}
async function openaiGenerate(request) {
  const base = (request.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/u, "");
  const body = {
    model: request.model,
    prompt: request.prompt,
    size: request.size,
    background: request.background,
    output_format: request.format,
    quality: request.quality,
    n: request.n
  };
  if (request.format === "jpeg") body.output_compression = 82;
  let endpoint = `${base}/images/generations`;
  let init;
  if (request.reference) {
    endpoint = `${base}/images/edits`;
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) form.append(key, String(value));
    form.append("image[]", new Blob([request.reference.data], { type: request.reference.mime }), request.reference.name);
    init = { method: "POST", headers: { authorization: `Bearer ${request.apiKey}` }, body: form, signal: request.signal };
  } else {
    init = {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${request.apiKey}` },
      body: JSON.stringify(body),
      signal: request.signal
    };
  }
  let response;
  for (let attempt = 1; response === void 0; attempt += 1) {
    try {
      if (proxyVariable() !== void 0) {
        agent ??= new EnvHttpProxyAgent();
        response = await proxyFetch(endpoint, { ...init, dispatcher: agent });
      } else {
        response = await proxyFetch(endpoint, init);
      }
    } catch (error) {
      if (request.signal.aborted) throw error;
      const cause = error.cause;
      const code = cause?.code ?? cause?.message ?? error.message;
      if (attempt === 1 && cause?.code !== void 0 && TRANSIENT.has(cause.code)) {
        await new Promise((resolve2) => setTimeout(resolve2, RETRY_DELAY_MS));
        if (request.signal.aborted) throw error;
        continue;
      }
      throw new StudioError(networkHint(base, code, attempt > 1), "NETWORK");
    }
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = void 0;
  }
  if (!response.ok) {
    const message = json?.error?.message ?? text.slice(0, 300);
    throw new StudioError(`OpenAI image request failed (${response.status}): ${message}`, response.status === 401 ? "AUTH" : "PROVIDER");
  }
  const data = Array.isArray(json?.data) ? json.data : [];
  const images = data.flatMap((item) => typeof item?.b64_json === "string" ? [new Uint8Array(Buffer.from(item.b64_json, "base64"))] : []);
  if (images.length === 0) throw new StudioError("OpenAI returned no image data", "PROVIDER");
  const usage = json?.usage;
  return {
    images,
    model: typeof json?.model === "string" ? json.model : request.model,
    usage: usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens) ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } : null
  };
}

// src/index.ts
var EDIT_SLOT_FILES = "You may draw a slot's picture yourself by overwriting its file in assets/ (e.g. write your own SVG); the studio notices on the next build and records it as your edit, so leave assets/ASSETS.json alone.";
var SLOTS_EXAMPLE = '{"hero": "\u5C0F\u9E21", "enemy": "\u72D0\u72F8", "card": {"label": "\u5361\u9762", "size": [256, 384]}, "pickup": null}';
function parseSlots(value) {
  if (value === void 0 || value === null || value === "") return void 0;
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new StudioError(`slots must be a JSON object, e.g. ${SLOTS_EXAMPLE}`, "BAD_SLOTS");
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StudioError(`slots must be a JSON object, e.g. ${SLOTS_EXAMPLE}`, "BAD_SLOTS");
  }
  return parsed;
}
function namingHint(slots) {
  return `The sidebar still calls ${slots.join(", ")} by the template's generic names; set slots.<slot>.label in game.json to the user's characters, in their language (e.g. "\u5C0F\u9E21"), so the sidebar names them.`;
}
var name = "czm-dsh-game-studio";
var inject = ["tools", "workingDirectory"];
var QUALITIES = ["low", "medium", "high"];
var PROVIDERS = ["openai", "codex"];
function candidateSummary(item) {
  return { number: item.number, id: item.id, file: item.file, pass: item.checks.pass, problems: item.checks.problems, model: item.model };
}
function presentation(kind, project, extra = {}) {
  return { studio: 1, kind, project, ...extra };
}
function apply(ctx, config = {}) {
  const model = config.openaiModel ?? OPENAI_DEFAULT_MODEL;
  const credentialName = config.openaiCredential ?? "OPENAI_API_KEY";
  let credentials;
  let jobs;
  let approval;
  let attachments;
  ctx.inject(["credentials"], (child) => {
    credentials = child.credentials;
    child.effect(() => () => {
      credentials = void 0;
    });
  });
  ctx.inject(["jobs"], (child) => {
    jobs = child.jobs;
    child.effect(() => () => {
      jobs = void 0;
    });
  });
  ctx.inject(["approval"], (child) => {
    approval = child.approval;
    child.effect(() => () => {
      approval = void 0;
    });
  });
  ctx.inject(["attachments"], (child) => {
    attachments = child.attachments;
    child.effect(() => () => {
      attachments = void 0;
    });
  });
  ctx.effect(() => () => {
    stopAllShares();
  });
  async function seesImages(exec) {
    try {
      const routed = exec.agent?.session?.requestHeader?.()?.config;
      const provider = routed?.provider ?? exec.agent?.options?.provider;
      const model2 = routed?.model ?? exec.agent?.options?.model;
      const llm = ctx.get?.("llm");
      if (provider === void 0 || model2 === void 0 || llm === void 0) return false;
      const info = await llm.resolveModelInfo(provider, model2, exec.signal);
      return Array.isArray(info?.inputModalities) && info.inputModalities.includes("image");
    } catch {
      return false;
    }
  }
  async function confirmSpend(exec, provider, generation, count, quality, reference) {
    if (config.confirmSpending === false) return;
    const notice = spendNotice({
      provider,
      model,
      label: generation.spec.label,
      wide: !generation.spec.transparent,
      count,
      quality,
      ...reference ? { reference: reference.name, ...reference.fromChat ? { referenceFromChat: true } : {} } : {}
    });
    await askToSpend(approval, exec, "game_studio_generate_asset", notice);
  }
  async function apiKey() {
    try {
      const hit = await credentials?.resolve(credentialName);
      if (typeof hit?.value === "string" && hit.value.length > 0) return hit.value;
    } catch {
    }
    const value = process.env[credentialName];
    if (value) return value;
    throw new StudioError(
      `No image-generation key: store a credential named ${credentialName} in DSH, or start DSH with ${credentialName} set. The game still runs with its bundled art without a key.`,
      "NO_KEY"
    );
  }
  async function hasOpenAIKey() {
    try {
      await apiKey();
      return true;
    } catch {
      return false;
    }
  }
  async function chooseProvider(requested) {
    const wanted = requested ?? config.imageProvider ?? "auto";
    if (wanted !== "auto") return wanted;
    if (await hasOpenAIKey()) return "openai";
    try {
      await resolveCodex(config.codexPath);
      return "codex";
    } catch {
    }
    throw new StudioError(
      `No image service is set up. Store an OpenAI key as ${credentialName} (fast, billed per image), or install and sign in to the Codex CLI (uses your Codex plan, minutes per image). The game still runs with its bundled art without one.`,
      "NO_PROVIDER"
    );
  }
  async function codexBatch(count) {
    const effort = config.codexReasoningEffort ?? "low";
    if (!CODEX_EFFORTS.includes(effort)) throw new StudioError(`codexReasoningEffort must be one of ${CODEX_EFFORTS.join(", ")}`, "BAD_CONFIG");
    return {
      command: await resolveCodex(config.codexPath),
      count,
      effort,
      ...config.codexModel ? { model: config.codexModel } : {},
      timeoutMs: Math.max(1, config.codexTimeoutMinutes ?? 15) * 6e4
    };
  }
  function startCodexJob(dir, generation, batch, exec) {
    return jobs.start({
      kind: "game-studio",
      label: `Codex: ${batch.count} ${generation.slot} image${batch.count === 1 ? "" : "s"} for ${basename6(dir)}`,
      owner: exec.agent.id,
      ...exec.callId !== void 0 ? { toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId } } : {},
      run: (job) => {
        const controller = new AbortController();
        const done = runCodexBatch(dir, generation, batch, String(job.id), controller.signal, (line) => {
          job.updateProgress(line);
        }).then((result) => ({
          status: result.status,
          ...result.errors.length > 0 ? { detail: result.errors[0].slice(0, 300) } : {},
          result: JSON.stringify({
            project: dir,
            slot: generation.slot,
            candidates: result.candidates.sort((a, b) => a.number - b.number).map((item) => ({ number: item.number, id: item.id, pass: item.checks.pass, problems: item.checks.problems })),
            errors: result.errors,
            next: "The candidates are in the Game Studio sidebar, labelled by number. Apply one with game_studio_apply_asset after the user picks it."
          })
        }), (error) => ({ status: "failed", detail: error instanceof Error ? error.message : String(error) }));
        return { cancel: (reason) => {
          controller.abort(reason);
        }, done };
      }
    });
  }
  function generator(signal) {
    return async (request) => {
      const response = await openaiGenerate({ ...request, apiKey: await apiKey(), baseUrl: config.openaiBaseUrl, model, signal });
      return { ...response, provider: "openai" };
    };
  }
  async function projectDir(exec, path) {
    if (exec.agent === void 0) throw new StudioError("This tool needs an agent session", "NO_SESSION");
    const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
    return resolveInside(cwd, path);
  }
  async function restoreVersion(dir, version) {
    return restoreProjectVersion(dir, version);
  }
  async function shareGame(dir, minutes, scope = "lan", signal) {
    return shareProjectGame(dir, minutes, scope, { cloudflaredPath: config.cloudflaredPath, signal });
  }
  async function exportGame(dir, fileName) {
    return exportProjectHtml(dir, fileName);
  }
  async function publishToPages(opts) {
    const { exec, ...rest } = opts;
    return publishProjectToPages({
      ...rest,
      ghPath: config.ghPath,
      githubRepo: config.githubRepo,
      pagesTimeoutMs: config.pagesTimeoutMs,
      ...exec !== void 0 ? { onApprove: (notice) => askToShare(approval, exec, "game_studio_publish", notice) } : {}
    });
  }
  const projectParam = { type: "string", required: true, description: "Game project folder, relative to the working directory." };
  const slotParam = { type: "string", required: true, description: "Asset slot name from game.json (the template's hero, enemy, pickup, background, or one the game added)." };
  const json = { type: "json" };
  ctx.tools.register(defineTool({
    name: "game_studio_create",
    description: 'Create a playable small web game from a built-in template, build it, and show it in the Game Studio sidebar. Templates: "collector" (default) is a 60-second 2D top-down collect-and-dodge game; "voxel" is the same loop in a 3D voxel world (Three.js, WebGL), whose characters are voxel models until the user applies their own art, which then shows as camera-facing sprites. When you reshape the voxel models, edit the boxes listed in MODELS in game.js and keep MODELS and window.__renderSlots. ' + RENDERS_CONTRACT + " " + GAME_STATE_CONTRACT + " " + EDIT_SLOT_FILES + " The new folder contains game.json (title, art style, asset slots, rules; rules are free-form: add any key and read it in game.js as window.GAME.rules.<key>, builds do not check rule names), game.js (the game code you may edit), and assets/. After this, offer to generate the user's own art with game_studio_generate_asset.",
    parameters: {
      path: { ...projectParam, description: "New, empty folder for the game, relative to the working directory." },
      title: { type: "string", required: true, description: "Game title shown on the title screen." },
      style: { type: "string", description: 'Art direction shared by all generated assets, e.g. "watercolor storybook, warm palette".' },
      template: { type: "string", enum: TEMPLATES, description: "Which template to start from. Default collector; use voxel when the user asks for 3D." },
      orientation: { type: "string", enum: ORIENTATIONS, description: 'How the game is held: portrait (default, phone upright) or landscape (side-scrollers, wide tracks or boards). Playtests and the sidebar preview follow it; it is saved as "orientation" in game.json.' },
      slots: { type: "json", description: `The game's art slots, as the sidebar shows them and AI art is made for: an object by slot name. A string renames a template slot after the user's character, in the user's language; an object {label, transparent (default true; false for a full-screen picture), size [w, h]} adds a new slot, or redraws a template slot to that shape (e.g. a full portrait background), with a plain placeholder picture; null drops a template slot the game does not need. Give each kind of picture the game really draws its own slot (cards, gems, towers, customers) instead of forcing them into hero / enemy / pickup. Each slot's picture reaches game.js as window.GAME.assets.<slot> (a data: URL). E.g. ${SLOTS_EXAMPLE}.` }
    },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("preview", value.project, { buildId: value.build.buildId })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const manifest = await createProject(dir, {
        title: args.title,
        style: args.style,
        template: args.template ?? "collector",
        slots: parseSlots(args.slots),
        ...args.orientation !== void 0 ? { orientation: args.orientation } : {}
      });
      const build = await buildProject(dir, `Created from the ${args.template ?? "collector"} template`);
      await writeState(dir, build);
      const unnamed = await unnamedSlots(manifest);
      return {
        project: dir,
        title: manifest.title,
        orientation: manifest.orientation ?? "portrait",
        slots: Object.fromEntries(Object.entries(manifest.slots).map(([slot, spec]) => [slot, spec.label])),
        rules: manifest.rules,
        build: { buildId: build.buildId, bytes: build.bytes },
        note: "Playable now with bundled art. Read game.json and game.js before you edit them (files you have not read cannot be edited), change rules in game.json or code in game.js, then call game_studio_build." + (unnamed.length > 0 ? ` ${namingHint(unnamed)}` : "")
      };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_build",
    description: "Rebuild the game after editing game.json or game.js, and refresh the Game Studio sidebar preview. Always call it after code or rule changes; check `node --check game.js` first if you edited the script. Every build that changed the game is kept as a version the user can go back to; pass a short note saying what changed. To check that the change works, call game_studio_playtest. " + RENDERS_CONTRACT + " " + EDIT_SLOT_FILES,
    parameters: {
      path: projectParam,
      note: { type: "string", description: 'A few words on what changed, shown in the version list (e.g. "Shield every 5 lanterns").' }
    },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("preview", value.project, { buildId: value.buildId })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const build = await buildProject(dir, args.note ?? "Rebuilt");
      await writeState(dir, build);
      const unnamed = await unnamedSlots(await loadManifest(dir));
      return {
        project: dir,
        buildId: build.buildId,
        bytes: build.bytes,
        artifact: build.artifact,
        ...unnamed.length > 0 ? { note: namingHint(unnamed) } : {}
      };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_generate_asset",
    description: "Generate candidate art for one asset slot. Two image services: openai (GPT Image API, about a minute, billed per image to the user's API key) and codex (the local Codex CLI and the user's Codex sign-in, no API key, several minutes per image, runs in the background and you get a completion notice). Omit provider to use the configured default. Before anything is spent the user is asked to approve the service, image count and expected cost; if they decline, ask what they want instead. Each candidate in a batch is a different take. Sprites must come back transparent; every image is checked for transparency and framing and fitted to the slot. Candidates are numbered per slot (#1, #2, \u2026) in the sidebar and in this result; talk about them by those numbers, and apply one with game_studio_apply_asset only after the user picks it or asked you to choose.",
    parameters: {
      path: projectParam,
      slot: slotParam,
      prompt: { type: "string", required: true, description: "What the asset should depict, in the user's words plus any detail you add. The art style from game.json is added automatically." },
      count: { type: "integer", description: "Number of candidates, 1-4. Default 2." },
      quality: { type: "string", enum: QUALITIES, description: "Image quality for openai. Default medium. Ignored by codex." },
      provider: { type: "string", enum: PROVIDERS, description: "Image service for this call. Omit to use the configured default." },
      reference: { type: "string", description: "Optional reference picture the art should follow (design, colours, style): a path in the working directory or of an image the user attached in chat." }
    },
    // Only reached when Codex has to run inside the call (no background jobs in this host).
    timeoutMs: 18e5,
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (args, value) => presentation("candidates", value.project, {
        slot: args.slot,
        provider: value.provider,
        count: value.count,
        job: value.job ?? null,
        candidates: value.candidates.map((item) => ({ id: item.id, file: item.file, pass: item.pass }))
      })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const count = Math.min(4, Math.max(1, Math.trunc(args.count ?? 2)));
      const provider = await chooseProvider(args.provider);
      const quality = provider === "openai" ? args.quality ?? "medium" : "auto";
      const generation = await prepareGeneration(dir, args.slot, args.prompt, quality);
      const reference = args.reference ? await loadReference(await ctx.workingDirectory.ensure(exec.agent, exec.signal), String(args.reference)) : void 0;
      const batch = provider === "codex" ? { ...await codexBatch(count), ...reference ? { reference } : {} } : void 0;
      await confirmSpend(exec, provider, generation, count, quality, reference);
      if (batch === void 0) {
        const { candidates, errors } = await generateCandidates(dir, args.slot, args.prompt, { count, quality, ...reference ? { reference } : {} }, generator(exec.signal));
        const cost = candidates.reduce((sum, item) => sum + (openaiCost(item.model, item.usage) ?? 0), 0);
        return {
          project: dir,
          slot: args.slot,
          provider,
          count,
          candidates: candidates.map(candidateSummary),
          errors,
          costUsd: Math.round(cost * 1e4) / 1e4
        };
      }
      let job;
      try {
        job = jobs === void 0 ? void 0 : startCodexJob(dir, generation, batch, exec);
      } catch {
        job = void 0;
      }
      if (job !== void 0) {
        return {
          project: dir,
          slot: args.slot,
          provider,
          count,
          job,
          status: "running",
          candidates: [],
          usage: null,
          note: `Codex is drawing ${count} image${count === 1 ? "" : "s"} in the background, usually 3-6 minutes. Each candidate shows up in the Game Studio sidebar as soon as it is ready, and you will get a completion notice with the ids. Tell the user it is running; do not wait or poll.`
        };
      }
      const result = await runCodexBatch(dir, generation, batch, `codex-${shortId()}`, exec.signal);
      if (result.candidates.length === 0) throw new StudioError(`Codex produced no image: ${result.errors[0] ?? "unknown error"}`, "PROVIDER");
      return { project: dir, slot: args.slot, provider, count, candidates: result.candidates.map(candidateSummary), errors: result.errors, usage: null };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_apply_asset",
    description: "Put one generated candidate into the game for its slot, rebuild, and refresh the preview. The previous asset is kept and can be restored with game_studio_revert_asset.",
    parameters: {
      path: projectParam,
      slot: slotParam,
      candidate: { type: "string", required: true, description: `The candidate's number as shown in the sidebar ("2" or "#2"), or its id.` }
    },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("preview", value.project, { buildId: value.buildId })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const { record, candidate, build } = await applyCandidate(dir, args.slot, String(args.candidate));
      return { project: dir, slot: args.slot, number: candidate.number, file: record.file, buildId: build.buildId, license: record.license };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_revert_asset",
    description: "Restore the previous asset of a slot, rebuild, and refresh the preview.",
    parameters: { path: projectParam, slot: slotParam },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("preview", value.project, { buildId: value.buildId })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const { restored, build } = await revertSlot(dir, args.slot);
      return { project: dir, slot: args.slot, restored, buildId: build.buildId };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_list",
    description: 'List the games in the working directory (every folder with game.json and .studio/, up to two levels down), most recently changed first, with title, 2D/3D, whether it is built, and how many versions it has. Use it to find the game the user means ("the penguin game") before editing it, instead of searching the folders yourself. The user sees the same games on the Game wall in the sidebar (+ \u2192 Game Studio \xB7 My games).',
    parameters: {},
    output: { schema: json, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
    async execute(_args, exec) {
      const cwd = await projectDir(exec, ".");
      const scan = await listGames(cwd, exec.signal);
      return {
        games: scan.games.map((game) => ({
          path: relative3(cwd, game.project) || ".",
          title: game.title,
          dimension: game.dimension ?? "unknown",
          built: game.built,
          versions: game.versions,
          updatedAt: game.updatedAt
        })),
        ...scan.partial ? { note: "The workspace is large; only part of it was searched. Ask the user for the folder if the game is missing." } : {}
      };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_export_wall",
    description: "Export the game wall: one offline HTML page with a tile for every built game in the working directory (or the ones listed), where clicking a tile plays that game full-window. Good for sending to friends or putting on a static host. Written to export/<name>.html in the working directory. Games are not rebuilt; ones never built are left out and reported.",
    parameters: {
      games: { type: "string", description: "Optional JSON array of game folders (relative paths from game_studio_list) in display order. Default: every game, newest first." },
      name: { type: "string", description: "File name without extension. Default game-wall." },
      lang: { type: "string", enum: ["zh", "en"], description: "Page language. Default: zh when the game titles are Chinese, else en." }
    },
    output: { schema: json, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const cwd = await projectDir(exec, ".");
      let projects;
      if (typeof args.games === "string" && args.games.trim() !== "") {
        let parsed;
        try {
          parsed = JSON.parse(args.games);
        } catch {
          throw new StudioError("games must be a JSON array of folder paths", "BAD_GAMES");
        }
        if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) throw new StudioError("games must be a JSON array of folder paths", "BAD_GAMES");
        projects = parsed;
      }
      const result = await exportWall({ root: cwd, projects, name: args.name, lang: args.lang, signal: exec.signal });
      return { ...result, file: relative3(cwd, result.file) };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_export",
    description: "Export the game as one self-contained HTML file (no network, works offline, opens in any browser or on a static host) into the project's export/ folder.",
    parameters: { path: projectParam, name: { type: "string", description: "File name without extension. Defaults to the game title." } },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("export", value.project, { file: value.file })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      return { project: dir, ...await exportGame(dir, args.name) };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_export_wechat",
    description: 'Export the game as a ready-to-open WeChat Mini Game package (`<project>/wx-minigame/`) from the exact same `game.js` and `game.json` source, enforcing WeChat\'s 4.00 MB main-package limit. Generates `project.config.json`, `game.json`, universal `weapp-adapter.js` (WebGL2 + Canvas2D + multi-touch pointer/touch + `localStorage` + WebAudio + capsule safe-area `window.GAME.safeArea`), `wx-config.js` + `window.GAME.watchRewardedAd()` (zero-interstitial IAA helper that defaults to instant free rewards before 100 UV), and `WECHAT_SUBMISSION_DRAFT.md` (pre-filled MP submission copy + 5 mandatory qualification system descriptions). Note: WeChat Mini Games render only to `<canvas id="game">` (2D Canvas or Three.js WebGL + CanvasTexture HUD), never HTML `<div>` overlays; run `game_studio_playtest` with `platform: "wechat"` to verify top-right UI clears WeChat\'s capsule button.',
    parameters: {
      path: projectParam,
      appid: { type: "string", description: 'WeChat Mini Game AppID (e.g. "wx1234567890abcdef"). Preserves existing AppID on rebuild; defaults to "touristappid" for local DevTools preview.' },
      shareTitle: { type: "string", description: "Optional default title for WeChat friend/Moments share cards." },
      adUnitId: { type: "string", description: 'Optional Rewarded Video Ad Unit ID ("adunit-..."). Leave empty before reaching 100 cumulative UV.' }
    },
    timeoutMs: 12e4,
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("export", value.project, { file: value.outDir })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      return exportWechatProject(dir, {
        ...typeof args.appid === "string" && args.appid.trim() ? { appid: args.appid } : {},
        ...typeof args.shareTitle === "string" && args.shareTitle.trim() ? { shareTitle: args.shareTitle } : {},
        ...typeof args.adUnitId === "string" ? { adUnitId: args.adUnitId } : {},
        signal: exec.signal
      });
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_upload_wechat",
    description: "Upload an exported WeChat Mini Game (`<project>/wx-minigame/`) as a WeChat \u4F53\u9A8C\u7248 / candidate release via the local WeChat DevTools CLI (`wechatide` or WeChat DevTools `cli`). Requires a real WeChat Mini Game `appid` (not `touristappid`) and asks the user for approval before uploading.",
    parameters: {
      path: projectParam,
      version: { type: "string", required: true, description: 'Release version string, e.g. "1.0.0".' },
      desc: { type: "string", description: "Player-facing Chinese release summary shown to WeChat reviewers (avoid git commit jargon)." },
      appid: { type: "string", description: 'Optional WeChat Mini Game AppID override ("wx...") written to project.config.json before upload.' },
      confirmToken: { type: "string", description: "Optional `confirmation_upload_...` token when `wechatide` prompts for first-time confirmation." }
    },
    timeoutMs: 12e4,
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      if (!findWechatCli(config.wechatCliPath)) {
        throw new StudioError(`WeChat DevTools CLI not found on this computer. ${NO_WECHAT_CLI_HINT}`, "NO_WECHAT_CLI");
      }
      const title = (await loadManifest(dir)).title;
      await askToShare(approval, exec, "game_studio_upload_wechat", {
        en: `Upload "${title}" (v${args.version}) to your WeChat Mini Game backend via WeChat DevTools CLI.`,
        zh: `\u901A\u8FC7\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177 CLI \u5C06\u300A${title}\u300B\uFF08v${args.version}\uFF09\u4E0A\u4F20\u5230\u4F60\u7684\u5FAE\u4FE1\u5C0F\u6E38\u620F\u540E\u53F0\u3002`
      });
      return uploadWechatProject(dir, {
        version: String(args.version ?? ""),
        ...typeof args.desc === "string" ? { desc: args.desc } : {},
        ...typeof args.appid === "string" ? { appid: args.appid } : {},
        ...typeof args.confirmToken === "string" ? { confirmToken: args.confirmToken } : {},
        cliPath: config.wechatCliPath,
        signal: exec.signal
      });
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_versions",
    description: "List the saved versions of the game, newest first. Every build that changed the game is a version (code, rules and art together); the user can go back to any of them with game_studio_restore_version.",
    parameters: { path: projectParam },
    output: { schema: json, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      const versions = await listVersions(dir);
      return {
        project: dir,
        versions: versions.slice(0, 20).map((v) => ({ version: v.number, note: v.note, createdAt: v.createdAt, buildId: v.buildId }))
      };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_restore_version",
    description: "Go back to an earlier version of the whole game (code, rules and art), rebuild, and refresh the preview. The current state stays in the list, so going back can be undone the same way.",
    parameters: { path: projectParam, version: { type: "integer", required: true, description: "Version number from game_studio_versions or the sidebar." } },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("preview", value.project, { buildId: value.buildId })
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      return { project: dir, ...await restoreVersion(dir, Math.trunc(args.version)) };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_playtest",
    description: "Play the latest game code in a headless Chrome or Edge on this computer and report what happened: phase changes (title \u2192 playing \u2192 won/lost), best score, hearts, frame rate, script errors, whether the hero stayed in view, and screenshots of the title, mid-game and end screens, plus close-ups of characters the game draws in code. " + GAME_STATE_CONTRACT + ' Use this instead of writing your own browser or screenshot scripts. Pass `rules` to change rules for this run only (e.g. {"duration": 3} to reach the win screen, {"hearts": 1} to test losing); the project, its build and its version history are not changed. While reshaping a character, pass characters: true to get only the close-ups, one image per slot, in a few seconds; do not write your own render scripts.',
    parameters: {
      path: projectParam,
      characters: { type: "boolean", description: "Only draw the close-ups of code-drawn characters (no play): fast, one image per slot. Default false." },
      seconds: { type: "integer", description: "How long the autopilot plays, 1-60. Default 15." },
      rules: { type: "string", description: 'JSON object of rule overrides from game.json for this run only, e.g. {"duration": 3}.' },
      portrait: { type: "boolean", description: 'true plays on a phone-shaped 390\xD7844 touch screen, false at 960\xD7540 landscape. Default follows "orientation" in game.json (portrait unless it says landscape); set that instead of passing this every time.' },
      platform: { type: "string", enum: PLAYTEST_PLATFORMS, description: `Runtime to simulate: "web" (default) or "wechat" (injects wx.* APIs, single-WebGL check, and renders WeChat's top-right capsule button on screenshots so UI collisions are immediately visible).` }
    },
    timeoutMs: 18e4,
    output: {
      schema: json,
      render: (_args, value) => [
        { type: "text", text: value.summary },
        ...(value.images ?? []).flatMap((image) => [
          { type: "text", text: `${image.name}:` },
          { type: "image", attachment: image.attachment }
        ])
      ]
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      let rules;
      if (args.rules !== void 0 && String(args.rules).trim() !== "") {
        try {
          rules = typeof args.rules === "string" ? JSON.parse(args.rules) : args.rules;
        } catch {
          throw new StudioError('rules must be a JSON object, e.g. {"duration": 3}', "BAD_RULES");
        }
        if (rules === null || typeof rules !== "object" || Array.isArray(rules)) throw new StudioError('rules must be a JSON object, e.g. {"duration": 3}', "BAD_RULES");
      }
      const report = await playtest(dir, {
        ...args.seconds !== void 0 ? { seconds: Number(args.seconds) } : {},
        ...rules ? { rules } : {},
        ...typeof args.portrait === "boolean" ? { portrait: args.portrait } : {},
        ...typeof args.platform === "string" ? { platform: args.platform } : {},
        ...args.characters === true ? { charactersOnly: true } : {},
        signal: exec.signal
      });
      let summary = describePlaytest(report).replaceAll(`${dir}/`, "");
      const images = [];
      if (attachments !== void 0 && await seesImages(exec)) {
        const limits = attachments.imageLimits ?? {};
        let budget = Math.min(limits.maxImageBytes ?? Infinity, limits.maxMessageImageBytes ?? Infinity);
        const order = ["characters", "mid", "end", "title"];
        for (const shot of [...report.shots].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))) {
          const data = await readFile13(shot.file);
          if (data.byteLength > budget) continue;
          try {
            images.push({ name: shot.name, attachment: await attachments.saveImage({ data: new Uint8Array(data), mediaType: shot.mediaType, name: basename6(shot.file) }) });
            budget -= data.byteLength;
          } catch {
          }
        }
      } else {
        summary += "\nThis model cannot view images here; open the screenshots with read_image if it can, or describe them from the numbers above.";
      }
      return {
        project: dir,
        summary,
        finalPhase: report.finalPhase,
        bestScore: report.bestScore,
        errors: report.errors.length,
        runDir: relative3(dir, report.runDir),
        images
      };
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_share",
    description: "Let a phone on the same Wi-Fi (or a friend on any network) play the game: opens a temporary read-only link that serves only this game's latest build, and shows its QR code in the Game Studio sidebar. By default the link is on the local network only; pass `public: true` to open a temporary public link via a Cloudflare Quick Tunnel (`trycloudflare.com`) that anyone on any network can open. Public links require `cloudflared` on the user's computer; when it is missing, this tool returns the install command \u2014 tell the user and do not download or install `cloudflared` yourself. The user approves opening the link first. It stops after `minutes` (default 30) or with stop: true. Rebuilds show up after a refresh.",
    parameters: {
      path: projectParam,
      minutes: { type: "integer", description: "How long the link stays open, 1-240. Default 30." },
      public: { type: "boolean", description: "Open a temporary public link via Cloudflare Quick Tunnel (requires cloudflared). Default false (local Wi-Fi only)." },
      stop: { type: "boolean", description: "Close the link now instead." }
    },
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => presentation("share", value.project, {})
    },
    async execute(args, exec) {
      const dir = await projectDir(exec, args.path);
      if (args.stop === true) {
        const stopped = stopShare(dir);
        await writeState(dir);
        return { project: dir, stopped };
      }
      const minutes = Math.min(240, Math.max(1, Math.trunc(args.minutes ?? 30)));
      const isPublic = args.public === true;
      try {
        if (isPublic) requireCloudflared(config.cloudflaredPath);
      } catch (error) {
        if (error instanceof StudioError && error.code === "NO_TUNNEL") {
          throw new StudioError(`${error.message} ${NO_TUNNEL_AGENT_HINT}`, "NO_TUNNEL");
        }
        throw error;
      }
      const title = (await loadManifest(dir)).title;
      await askToShare(approval, exec, "game_studio_share", isPublic ? {
        en: `Open a temporary public link for ${minutes} minutes: anyone with the link can play "${title}", and traffic goes through Cloudflare's servers. Only this game's latest build is served.`,
        zh: `\u5F00\u4E00\u4E2A\u516C\u7F51\u4E34\u65F6\u8BD5\u73A9\u94FE\u63A5 ${minutes} \u5206\u949F\uFF1A\u62FF\u5230\u94FE\u63A5\u7684\u4EFB\u4F55\u4EBA\u90FD\u80FD\u73A9\u300A${title}\u300B\uFF0C\u6D41\u91CF\u7ECF\u8FC7 Cloudflare \u7684\u670D\u52A1\u5668\u3002\u53EA\u63D0\u4F9B\u8FD9\u4E2A\u6E38\u620F\u6700\u65B0\u7684\u6784\u5EFA\u6587\u4EF6\u3002`
      } : {
        en: `Open a temporary link on your local network for ${minutes} minutes so a phone on the same Wi-Fi can play "${title}". Only this game's latest build is served.`,
        zh: `\u5728\u5C40\u57DF\u7F51\u5F00\u653E\u4E00\u4E2A\u4E34\u65F6\u8BD5\u73A9\u94FE\u63A5 ${minutes} \u5206\u949F\uFF0C\u8BA9\u540C\u4E00 Wi-Fi \u4E0B\u7684\u624B\u673A\u80FD\u73A9\u300A${title}\u300B\u3002\u53EA\u63D0\u4F9B\u8FD9\u4E2A\u6E38\u620F\u6700\u65B0\u7684\u6784\u5EFA\u6587\u4EF6\u3002`
      });
      try {
        return { project: dir, ...await shareGame(dir, minutes, isPublic ? "public" : "lan", exec.signal), note: "The QR code is in the Game Studio sidebar." };
      } catch (error) {
        if (error instanceof StudioError && error.code === "NO_TUNNEL") {
          throw new StudioError(`${error.message} ${NO_TUNNEL_AGENT_HINT}`, "NO_TUNNEL");
        }
        throw error;
      }
    }
  }));
  ctx.tools.register(defineTool({
    name: "game_studio_publish",
    description: "Publish the built game (or the whole game wall) to GitHub Pages for a permanent public link (`https://<user>.github.io/<repo>/<game>/`) that works even after the user closes their computer. Requires the GitHub CLI (`gh`) installed and signed in (`gh auth login`) on this computer; when `gh` is missing or not signed in, tell the user how to install and sign in \u2014 do not download, install, or run `gh auth login` yourself. Uploads only the built self-contained HTML file to a public repository under the user's GitHub account (default `dsh-games`), so published game files are public. Refuses to write to any existing repository that does not carry its `.czm-dsh-game-studio.json` marker. Asks the user for approval before publishing or removing. Pass `remove: true` to delete a published game (or the wall) from the repository.",
    parameters: {
      path: { type: "string", description: "Game project folder, relative to the working directory. Required unless wall is true." },
      wall: { type: "boolean", description: "Publish (or remove) the whole game wall instead of a single game; path may be omitted. Default false." },
      games: { type: "string", description: "When wall is true: optional JSON array of game folders (relative paths from game_studio_list) in display order. Default: every built game, newest first." },
      remove: { type: "boolean", description: "Remove this game (or the game wall) from the GitHub Pages repository and regenerate the directory page. Default false." }
    },
    timeoutMs: 24e4,
    output: {
      schema: json,
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => value.project ? presentation("publish", value.project, { url: value.url }) : void 0
    },
    async execute(args, exec) {
      const cwd = await projectDir(exec, ".");
      const isWall = args.wall === true;
      const isRemove = args.remove === true;
      let projects;
      if (isWall && typeof args.games === "string" && args.games.trim() !== "") {
        let parsed;
        try {
          parsed = JSON.parse(args.games);
        } catch {
          throw new StudioError("games must be a JSON array of folder paths", "BAD_GAMES");
        }
        if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) throw new StudioError("games must be a JSON array of folder paths", "BAD_GAMES");
        projects = parsed;
      }
      const dir = isWall ? typeof args.path === "string" && args.path.trim() !== "" ? await projectDir(exec, args.path) : void 0 : await projectDir(exec, String(args.path ?? ""));
      try {
        return await publishToPages({
          cwd,
          ...dir ? { dir } : {},
          wall: isWall,
          ...projects ? { projects } : {},
          remove: isRemove,
          exec,
          signal: exec.signal
        });
      } catch (error) {
        if (error instanceof StudioError && error.code === "NO_GH") {
          throw new StudioError(`${error.message} ${NO_GH_AGENT_HINT}`, "NO_GH");
        }
        if (error instanceof StudioError && error.code === "GH_NOT_LOGGED_IN") {
          throw new StudioError(`${error.message} ${GH_AUTH_AGENT_HINT}`, "GH_NOT_LOGGED_IN");
        }
        throw error;
      }
    }
  }));
  ctx.inject(["commands"], (child) => {
    child.commands.register({
      name: "game-studio",
      description: "Game Studio sidebar actions (apply, revert, build, export, restore, share, unshare, status, wall, publish, unpublish)",
      input: { hint: '<apply|revert|build|export|restore|share|unshare|status|wall|publish|unpublish> {"project": "...", ...}' },
      async handler({ agent: agent2, rawInput }) {
        try {
          const input = String(rawInput).trim();
          const space = input.search(/\s/u);
          const action = space < 0 ? input : input.slice(0, space);
          const payload = space < 0 ? {} : JSON.parse(input.slice(space + 1));
          const cwd = await ctx.workingDirectory.ensure(agent2);
          if (action === "wall") {
            const projects = Array.isArray(payload.projects) ? payload.projects.filter((item) => typeof item === "string") : void 0;
            const lang = payload.lang === "zh" || payload.lang === "en" ? payload.lang : void 0;
            const wall = await exportWall({ root: cwd, projects, lang });
            return { kind: "success", text: JSON.stringify(wall) };
          }
          if (action === "publish" || action === "unpublish" || action === "publish-wall") {
            const isWall = action === "publish-wall" || payload.wall === true || payload.wall === "true";
            const isRemove = action === "unpublish" || payload.remove === true || payload.remove === "true";
            const projects = Array.isArray(payload.projects) ? payload.projects.filter((item) => typeof item === "string") : void 0;
            const lang = payload.lang === "zh" || payload.lang === "en" ? payload.lang : void 0;
            const dir2 = isWall ? void 0 : resolveInside(cwd, String(payload.project ?? ""));
            const published = await publishToPages({
              cwd,
              ...dir2 ? { dir: dir2 } : {},
              wall: isWall,
              ...projects ? { projects } : {},
              remove: isRemove,
              ...lang ? { lang } : {}
            });
            return { kind: "success", text: JSON.stringify(published) };
          }
          const dir = resolveInside(cwd, String(payload.project ?? ""));
          let result;
          if (action === "apply") result = await applyCandidate(dir, String(payload.slot), String(payload.candidate));
          else if (action === "revert") result = await revertSlot(dir, String(payload.slot));
          else if (action === "build") {
            const build = await buildProject(dir, "Rebuilt from the sidebar");
            await writeState(dir, build);
            result = build;
          } else if (action === "export") result = await exportGame(dir);
          else if (action === "export-wechat") result = await exportWechatProject(dir, { ...typeof payload.appid === "string" ? { appid: payload.appid } : {} });
          else if (action === "restore") result = await restoreVersion(dir, Math.trunc(Number(payload.version)));
          else if (action === "share") result = await shareGame(dir, Number(payload.minutes ?? 30), payload.scope === "public" ? "public" : "lan");
          else if (action === "unshare") {
            stopShare(dir);
            await writeState(dir);
            result = { stopped: true };
          } else if (action === "status") {
            const state = await writeState(dir);
            result = { share: state.share };
          } else return { kind: "error", text: `Unknown action "${action}"` };
          return { kind: "success", text: JSON.stringify(result) };
        } catch (error) {
          if (error instanceof StudioError && error.code === "NO_TUNNEL") {
            return {
              kind: "error",
              text: JSON.stringify({
                code: "NO_TUNNEL",
                platform: process.platform,
                install: cloudflaredInstallCommand(process.platform),
                message: error.message
              })
            };
          }
          if (error instanceof StudioError && error.code === "NO_GH") {
            return {
              kind: "error",
              text: JSON.stringify({
                code: "NO_GH",
                platform: process.platform,
                install: ghInstallCommand(process.platform),
                message: error.message
              })
            };
          }
          if (error instanceof StudioError && error.code === "GH_NOT_LOGGED_IN") {
            return {
              kind: "error",
              text: JSON.stringify({
                code: "GH_NOT_LOGGED_IN",
                message: error.message
              })
            };
          }
          if (error instanceof StudioError && error.code === "REPO_NOT_OURS") {
            return {
              kind: "error",
              text: JSON.stringify({
                code: "REPO_NOT_OURS",
                repo: error.repo ?? (config.githubRepo ?? DEFAULT_GITHUB_REPO),
                message: error.message
              })
            };
          }
          if (error instanceof StudioError && error.code === "GH_FAILED") {
            return {
              kind: "error",
              text: JSON.stringify({
                code: "GH_FAILED",
                message: error.message
              })
            };
          }
          return { kind: "error", text: error instanceof Error ? error.message : String(error) };
        }
      }
    });
  });
}
export {
  apply,
  inject,
  name
};
