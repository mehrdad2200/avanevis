/* Avanevis: a Persian, installable interface for tinyasr (https://github.com/dkaraush/tinyasr).
   The recognition flow is adapted from tinyasr's web demo. GPL-3.0-or-later. */
"use strict";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fa = n => Number(n).toLocaleString("fa-IR", { maximumFractionDigits: 1 });
const store = {
  get(k, d = null) { try { const v = localStorage.getItem("avanevis." + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("avanevis." + k, v); } catch {} },
};
const status = s => $("status").textContent = s;
let toastTimer;
function toast(s) {
  const t = $("toast"); t.textContent = s; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ---------------- model files: kept in Cache Storage, so they work offline ---------------- */
// looked for in order: a models/ folder next to the app (if you add one), then the tinyasr repository
const SOURCES = ["models/", "https://raw.githubusercontent.com/dkaraush/tinyasr/main/models/", "https://dkaraush.github.io/tinyasr/models/"];
const CACHE = "avanevis-models-v1";
const cacheKey = name => new URL("model-cache/" + name, location.href).href;
const openCache = () => window.caches ? caches.open(CACHE).catch(() => null) : Promise.resolve(null);

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  if (!window.DecompressionStream) throw new Error("مرورگر قدیمی است؛ آن را به‌روز کن");
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
async function fetchModel(name, mb, onProgress) {
  const cache = await openCache();
  const hit = cache && await cache.match(cacheKey(name));
  if (hit) return gunzip(await hit.arrayBuffer());
  for (const base of SOURCES) {
    try {
      const r = await fetch(base + name + ".gz");
      if (!r.ok) continue;
      const total = +r.headers.get("content-length") || mb * 1e6, rd = r.body.getReader(), parts = [];
      let got = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(got, total); }
      const blob = new Blob(parts);
      const data = await gunzip(await blob.arrayBuffer());  // a cut-off download fails here and is not kept
      if (cache) await cache.put(cacheKey(name), new Response(blob)).catch(() => toast("فضای کافی برای ذخیره‌ی مدل نیست"));
      return data;
    } catch (err) { console.warn(base + name, err); }
  }
  throw new Error("دانلود نشد؛ اینترنت یا فیلترشکن را بررسی کن");
}
// files shipped with the app
async function local(name) {
  const r = await fetch(name);
  if (!r.ok) throw new Error(name + ": " + r.status);
  return gunzip(await r.arrayBuffer());
}

/* ---------------- language names ---------------- */
const FA_EXTRA = { "uz-Latn": "ازبکی (لاتین)", "uz-Latin-Russian": "ازبکی (لاتین و روسی)", "uz-Cyrl": "ازبکی (سیریلیک)", sr_latn: "صربی (لاتین)",
  "no-Bokmål": "نروژی (بوکمُل)", "no-Nynorsk": "نروژی (نی‌نُشک)", "ja-Hira": "ژاپنی (هیراگانا)", "ja-Kana": "ژاپنی (کاتاکانا)",
  "zh-Hans": "چینی (ساده‌شده)", "zh-Hant": "چینی (سنتی)", "ku-Kurmanji": "کردی کرمانجی", "ku-Sorani": "کردی سورانی", yue: "کانتونی",
  "ar-Levantine": "عربی شامی", "ar-Gulf": "عربی خلیجی", "hi-Deva": "هندی (دیواناگری)", "mr-Deva": "مراتی (دیواناگری)" };
const base = t => t.split(/[-_]/)[0].toLowerCase();
const nativeName = l => NAMES[l] || NAMES[base(l)] || (() => { try { return new Intl.DisplayNames([base(l)], { type: "language" }).of(base(l)); } catch { return l; } })();
function faName(l) {
  if (FA_EXTRA[l]) return FA_EXTRA[l];
  try { return new Intl.DisplayNames(["fa"], { type: "language" }).of(l); } catch { return nativeName(l); }
}

/* ---------------- choosing language and model ---------------- */
let chosen = store.get("choice", "fa");  // "auto" or a model's language code
const modelIndexOf = code => MODELS.findIndex(m => m.langs.includes(code));
if (chosen !== "auto" && modelIndexOf(chosen) < 0) chosen = "fa";
const auto = () => chosen === "auto";
function code(file, l) {
  const M = MODELS.find(m => m.file === file);
  l = CODES[l] || l;
  return M.langs.includes(l) ? l : M.langs.find(t => base(t) === l) || M.langs[0];
}
function lastLang() { const l = store.get("lang"); return l && l in MODEL_OF ? l : "fa"; }
const saveLang = l => store.set("lang", l);
function setChoice(l) {
  chosen = l; store.set("choice", l);
  let quick = false;
  document.querySelectorAll(".chip[data-lang]").forEach(c => { const on = c.dataset.lang === l; c.classList.toggle("on", on); quick = quick || on; });
  $("langBtn").classList.toggle("on", !quick);
  $("langLabel").textContent = quick ? "زبان‌های دیگر" : faName(l);
}

/* ---------------- engine ---------------- */
let worker, recording = null, recAudio = [], fileMode = false, ready = false, working = false;
const loaded = {}, loading = {};
const threads = () => self.crossOriginIsolated && typeof SharedArrayBuffer === "function" ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
const getBin = f => fetch(f).then(r => { if (!r.ok) throw new Error(f + ": " + r.status); return r.arrayBuffer(); });
const pick = name => getBin(name + "-relaxed.wasm").catch(() => null).then(b => b && WebAssembly.validate(b) ? b : getBin(name + ".wasm"));
let helperSrc = "";

async function boot() {
  const n = threads();
  const [wasm, vad, para, mt, helper] = await Promise.all([
    pick("tinyasr"),
    local("silero_vad.onnx.gz"),
    local("tinypar.tpar.gz").catch(() => null),
    n > 1 ? pick("tinyasr-mt").catch(() => null) : null,
    fetch("helper-worker.js").then(r => r.text()),
  ]);
  helperSrc = helper;
  worker = new Worker("asr-worker.js");
  worker.onmessage = onWorker;
  worker.onerror = e => { status("خطای موتور: " + e.message); setBusy(false); };
  worker.postMessage({ type: "init", wasm, vad, para, mt, threads: n, helper }, [wasm, vad].concat(para ? [para] : [], mt ? [mt] : []));
}

function progress(text, a, b) {
  $("dl").hidden = false; $("dlText").textContent = text;
  $("dlNum").textContent = b ? `${fa(a / 1e6)} از ${fa(b / 1e6)} مگابایت` : "";
  $("dlBar").style.width = b ? Math.min(100, 100 * a / b) + "%" : "100%";
}
// download (or read from cache) a model and hand it to the worker; resolves once it is loaded there
function getModel(i) {
  const M = MODELS[i];
  if (loaded[M.file]) return Promise.resolve();
  if (loading[M.file]) return loading[M.file].p;
  const item = {};
  item.p = new Promise((res, rej) => { item.res = res; item.rej = rej; });
  loading[M.file] = item;
  const label = faName(M.langs[0]);
  (async () => {
    try {
      progress(`آماده‌سازی مدل ${label}…`);
      const buf = await fetchModel(M.file, M.mb, (a, b) => progress(`دانلود مدل ${label}`, a, b));
      progress(`بارگذاری مدل ${label}…`);
      worker.postMessage({ type: "model", file: M.file, buf }, [buf]);
    } catch (err) { $("dl").hidden = true; delete loading[M.file]; item.rej(err); }
  })();
  return item.p;
}

/* ---------------- transcript ---------------- */
let paras = [[]], paraSrc = [null], openW = [], tail = [], follow = true, lastPara = 0;
const EMPTY = '<span class="empty">متن اینجا ظاهر می‌شود.<br>دکمه‌ی میکروفون را بزن یا یک فایل رها کن.</span>';
function spans(ws, pi) {
  const click = pi !== undefined && paraSrc[pi];
  return ws.map((w, i) => {
    if (w.text === "\n" || w.text === "\n\n") return w.text;
    return (i && !w.join ? " " : "") + (click ? `<span class="w click" data-t="${(+w.start).toFixed(2)}" data-p="${pi}">${esc(w.text)}</span>` : esc(w.text));
  }).join("");
}
const frozenEl = document.createElement("span"), openEl = document.createElement("span"), tailEl = document.createElement("span");
tailEl.className = "tail";
const joinWords = ws => ws.map((w, i) => /^\n+$/.test(w.text) ? w.text : (i && !w.join && !/^\n+$/.test(ws[i - 1].text) ? " " : "") + w.text).join("");
const fullText = () => [...paras, openW.concat(tail)].map(joinWords).filter(Boolean).join("\n\n").trim();
function show() {
  const out = $("out"), n = paras.flat().concat(openW, tail).filter(w => !/^\n+$/.test(w.text) && !w.join).length;
  $("count").textContent = fa(n) + " کلمه";
  if (!paras.flat().length && !openW.length && !tail.length) { out.innerHTML = EMPTY; return; }
  if (!out.contains(frozenEl)) { out.innerHTML = ""; out.append(frozenEl, openEl, tailEl); }
  const has = paras[paras.length - 1].length;
  openEl.innerHTML = (has && openW.length && !openW[0].join ? " " : "") + spans(openW);
  tailEl.innerHTML = tail.length ? ((has || openW.length) && !tail[0].join ? " " : "") + spans(tail) : "";
  if (follow) out.scrollTop = out.scrollHeight;
}
let shown = 0;
function renderFrozen() {
  frozenEl.innerHTML = paras.map((p, i) => p.length ? spans(p, i) : null).filter(x => x !== null).join("\n\n");
  // only words that just arrived fade in
  const words = frozenEl.querySelectorAll(".w");
  words.forEach((w, i) => { if (i < shown) w.style.animation = "none"; });
  shown = words.length;
}
function newPara() { if (paras[paras.length - 1].length) { paras.push([]); paraSrc.push(null); } }
function clearText() {
  if (recording?.rec) recording.rec.cleared = true;
  paraSrc.forEach(u => u && URL.revokeObjectURL(u));
  paras = [[]]; paraSrc = [null]; openW = []; tail = []; lastPara = 0; shown = 0; recAudio = [];
  const pl = $("player"); pl.pause(); pl.removeAttribute("src"); pl.style.display = "none"; $("save").hidden = true;
  renderFrozen(); show();
}

function setBusy(b) {
  working = b;
  $("mic").disabled = !ready || (b && !recording);
  $("file").disabled = !ready || b;
  document.querySelectorAll(".chip").forEach(c => c.disabled = b);
}

function onWorker(ev) {
  const m = ev.data;
  if (m.type === "ready") {
    ready = true; setBusy(false);
    status(m.threads > 1 ? `آماده (${fa(m.threads)} رشته‌ی پردازشی)` : "آماده");
  } else if (m.type === "loaded") {
    loaded[m.file] = true; $("dl").hidden = true; loading[m.file]?.res();
  } else if (m.type === "error") {
    console.error(m.text);
    $("dl").hidden = true;
    for (const [f, item] of Object.entries(loading)) if (!loaded[f]) { delete loading[f]; item.rej(new Error(m.text.split("\n")[0])); }
    if (recording) stopMic();
    setBusy(false); status("خطا: " + m.text.split("\n")[0]);
  } else if (m.type === "events") {
    if (m.reset) { paras[paras.length - 1].length = 0; openW = []; tail = []; renderFrozen(); }
    for (const e of m.ev) {
      if (e.type === "commit") { paras[paras.length - 1].push(...e.words); openW = []; tail = []; renderFrozen(); }
      else if (e.type === "replace") { const cur = paras[paras.length - 1]; cur.splice(0, cur.length, ...e.words); openW = []; tail = []; renderFrozen(); }
      else if (e.type === "partial") { openW = e.open; tail = e.tail; }
    }
    show();
  } else if (m.type === "stopped") {
    renderFrozen(); show(); addHistory(paras[lastPara]);
  } else if (m.type === "progress") {
    status(`در حال تبدیل… ${fa(Math.round(100 * m.done))}٪`);
    progress("تبدیل فایل", 0, 0); $("dlBar").style.width = 100 * m.done + "%";
  } else if (m.type === "filedone") {
    $("dl").hidden = true;
    status(`تمام شد (${faName(m.lang)}) · ${fa(1 / m.rtf)} برابر سریع‌تر از زمان واقعی. روی هر کلمه بزن تا پخش شود.`);
    setBusy(false); addHistory(paras[0]); toast("متن آماده است ✨");
  }
}

/* ---------------- automatic language detection (tinylid) ---------------- */
let lid = null, lidLangs = null, lidSeq = 0, lidBooting = null;
const lidWait = {};
const LID_AT = [[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6], [20, 0.6]];
const LID_MOVE = 0.4;
function lidBoot() {
  if (lidBooting) return lidBooting;
  lidBooting = (async () => {
    const n = threads();
    const [wasm, model, mt] = await Promise.all([pick("tinyasr"), local("tinylid.bin.gz"), n > 1 ? pick("tinyasr-mt").catch(() => null) : null]);
    lid = new Worker("lid-worker.js");
    await new Promise((resolve, reject) => {
      lid.onerror = reject;
      lid.onmessage = ev => {
        const m = ev.data;
        if (m.type === "ready") { lidLangs = m.langs; resolve(); }
        else if (m.type === "probs") { lidWait[m.id]?.(m.probs); delete lidWait[m.id]; }
      };
      lid.postMessage({ type: "init", wasm, model, mt, threads: n, helper: helperSrc }, [wasm, model].concat(mt ? [mt] : []));
    });
  })();
  lidBooting.catch(() => lidBooting = null);
  return lidBooting;
}
function detect(x) {
  if (!lid || !lidLangs) return Promise.resolve(null);
  const id = ++lidSeq;
  return new Promise(res => {
    lidWait[id] = probs => {
      if (!probs) return res(null);
      const top = [...probs].map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p).slice(0, 5);
      res({ lang: top[0].lang, p: top[0].p, top });
    };
    lid.postMessage({ type: "predict", id, x }, [x.buffer]);
  });
}
// only the speech: 30 ms frames louder than the noise floor, plus 200 ms around them
function speechOnly(a) {
  const hop = 480, nf = Math.floor(a.length / hop);
  if (!nf) return a.subarray(0, 0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const floor = [...db].sort((x, y) => x - y)[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55), pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) if (db[f] > thr) for (let g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = 1;
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * hop);
  let o = 0;
  for (let f = 0; f < nf; f++) if (keep[f]) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; }
  return out;
}
async function verdict(x, sec, minP) {
  const sp = speechOnly(x);
  if (sp.length < sec * 16000) return undefined;
  const r = await detect(sp.slice(0, sec * 16000));
  if (!r) return r;
  $("lid").hidden = false;
  $("lid").textContent = "حدس زبان: " + r.top.slice(0, 3).map(t => `${faName(t.lang === "other" ? "und" : t.lang)} ${fa(Math.round(100 * t.p))}٪`).join(" · ");
  r.sure = r.p >= minP && r.lang !== "other";
  return r;
}
const likeliest = r => r.top.find(t => t.lang in MODEL_OF && t.p >= 0.1) || null;
const concat = chunks => {
  const x = new Float32Array(chunks.reduce((a, c) => a + c.length, 0));
  let k = 0; for (const c of chunks) { x.set(c, k); k += c.length; }
  return x;
};
function autoStep(rec) {
  if (!lidLangs || rec.busy || rec.done || rec.step >= LID_AT.length) return;
  const [sec, minP] = LID_AT[rec.step];
  if (recAudio.reduce((a, c) => a + c.length, 0) < sec * 16000) return;
  rec.busy = true;
  verdict(concat(recAudio), sec, minP).then(r => {
    rec.busy = false;
    if (r !== undefined) rec.step++;
    if (!r || !r.sure || !(r.lang in MODEL_OF)) return;
    if (r.lang === rec.lang) { rec.confirmed = true; saveLang(r.lang); return; }
    if (rec.confirmed && r.p < 0.8) return;
    saveLang(r.lang); rec.confirmed = true;
    switchTo(rec, r);
  });
}
async function finalCheck(rec) {
  if (rec.confirmed || !recAudio.length || !lidLangs) return;
  const x = concat(recAudio), sec = speechOnly(x).length / 16000;
  if (sec < 0.5 || sec > 30) return;
  const r = await verdict(x, sec, 0.6);
  if (!r) return;
  if (r.sure) {
    if (!(r.lang in MODEL_OF)) return;
    saveLang(r.lang);
    if (r.lang !== rec.lang) switchTo(rec, r);
    return;
  }
  const t = likeliest(r);
  if (t && t.p >= LID_MOVE && t.lang !== rec.lang) switchTo(rec, t);
}
async function switchTo(rec, r) {
  const mi = MODEL_OF[r.lang];
  status(`تغییر زبان به ${faName(r.lang)}…`);
  try { await getModel(mi); } catch (err) { status(err.message); return; }
  if ((recording && recording.rec !== rec) || fileMode || rec.cleared || (rec.done && paras[paras.length - 1] !== rec.para)) return;
  rec.lang = r.lang;
  const live = recording?.rec === rec, file = MODELS[mi].file;
  worker.postMessage({ type: "replay", file, lang: code(file, r.lang), chunks: recAudio.map(c => c.slice()), finish: !live });
  if (!live) worker.postMessage({ type: "stop" });
  status((live ? "در حال شنیدن… " : "زبان: ") + faName(r.lang));
}

/* ---------------- microphone ---------------- */
// the device's own rate, resampled to 16 kHz in an AudioWorklet, 40 ms pieces
async function openMic(raw, onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true });
  let ctx;
  try {
    ctx = new AudioContext();
    await ctx.audioWorklet.addModule("mic-worklet.js");
    const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, "p");
    node.port.onmessage = ev => onChunk(ev.data);
    src.connect(node);
    if (ctx.state === "suspended") await ctx.resume();
    return { stream, ctx, node };
  } catch (err) { stream.getTracks().forEach(t => t.stop()); ctx?.close(); throw err; }
}
function closeMic(m) { m.node.port.onmessage = null; m.stream.getTracks().forEach(t => t.stop()); m.ctx.close(); }

let clock = 0, startedAt = 0, wake = null;
const mmss = s => [Math.floor(s / 60), Math.floor(s % 60)].map(n => n.toLocaleString("fa-IR", { minimumIntegerDigits: 2 })).join(":");
const micError = err => ({ NotAllowedError: "اجازه‌ی میکروفون داده نشد؛ از تنظیمات مرورگر فعالش کن", NotFoundError: "میکروفونی پیدا نشد", NotReadableError: "میکروفون در اختیار برنامه‌ی دیگری است" }[err.name] || "خطا: " + err.message);

async function startMic() {
  if (!navigator.mediaDevices?.getUserMedia) { toast("میکروفون فقط روی https کار می‌کند"); return; }
  fileMode = false; $("player").style.display = "none"; $("player").pause(); $("save").hidden = true; $("lid").hidden = true;
  setBusy(true);
  try {
    if (auto()) { status("آماده‌سازی تشخیص زبان…"); await lidBoot(); }
    const startLang = auto() ? lastLang() : chosen;
    const mi = auto() ? MODEL_OF[startLang] : modelIndexOf(chosen), file = MODELS[mi].file;
    await getModel(mi);
    recAudio = []; newPara(); lastPara = paras.length - 1;
    const rec = { lang: startLang, step: 0, busy: false, done: false, para: paras[lastPara] };
    let peak = 0, heard = 0, raw = true, started = false;
    const pending = [];
    const onChunk = x => {
      let sum = 0;
      for (const v of x) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
      level = Math.min(1, Math.sqrt(sum / x.length) * 7);
      heard += x.length;
      // some setups deliver only silence from the raw microphone: reopen with the browser's processing
      if (raw && heard >= 32000 && peak < 0.001 && recording?.rec === rec) {
        raw = false; closeMic(recording);
        openMic(false, onChunk).then(m => { if (recording?.rec === rec) Object.assign(recording, m); else closeMic(m); })
          .catch(err => { stopMic(); status(micError(err)); });
      }
      recAudio.push(x.slice());
      if (!started) { pending.push(x); return; }
      worker.postMessage({ type: "audio", x }, [x.buffer]);
      if (auto()) autoStep(rec);
    };
    const mic = await openMic(true, onChunk);
    worker.postMessage({ type: "start", file, lang: code(file, startLang) });
    started = true;
    pending.forEach(x => worker.postMessage({ type: "audio", x }, [x.buffer]));
    recording = { ...mic, rec };
    $("mic").disabled = false; $("mic").setAttribute("aria-label", "توقف ضبط");
    document.querySelector(".orbwrap").classList.add("rec");
    startedAt = Date.now(); clock = setInterval(() => $("timer").textContent = mmss((Date.now() - startedAt) / 1000), 250);
    status(`در حال شنیدن… (${faName(startLang)})`);
    navigator.vibrate?.(30);
    navigator.wakeLock?.request("screen").then(w => { if (recording) wake = w; else w.release(); }).catch(() => {});
  } catch (err) { setBusy(false); status(err.name && err.name !== "Error" ? micError(err) : err.message); }
}
function stopMic() {
  const r = recording; recording = null;
  if (!r) return;
  r.rec.done = true;
  closeMic(r); clearInterval(clock); level = 0; wake?.release(); wake = null;
  if (auto() && !r.rec.cleared) finalCheck(r.rec);
  worker.postMessage({ type: "stop" });
  document.querySelector(".orbwrap").classList.remove("rec");
  $("mic").setAttribute("aria-label", "شروع ضبط");
  setBusy(false); status("متوقف شد"); navigator.vibrate?.(30);
  $("save").hidden = !recAudio.length;
  const pi = paras.indexOf(r.rec.para);
  if (recAudio.length && pi >= 0) {
    paraSrc[pi] = URL.createObjectURL(wav(recAudio));
    const pl = $("player"); pl.src = paraSrc[pi]; pl.dataset.p = pi; pl.style.display = "block"; pl.style.height = "54px";
  }
}

/* ---------------- files ---------------- */
async function transcribeFile(f) {
  if (!ready) { toast("موتور هنوز آماده نیست"); return; }
  if (recording) stopMic();
  if (working) { toast("صبر کن کار قبلی تمام شود"); return; }
  fileMode = true; clearText(); lastPara = 0; setBusy(true); $("lid").hidden = true;
  const pl = $("player"); paraSrc[0] = URL.createObjectURL(f); pl.src = paraSrc[0]; pl.dataset.p = "0"; pl.style.display = "block";
  pl.style.height = f.type.startsWith("video") ? "" : "54px";
  try {
    status("خواندن فایل…");
    const tmp = new AudioContext();
    let dec;
    try { dec = await tmp.decodeAudioData(await f.arrayBuffer()); }
    catch { throw new Error("این قالب صوتی در مرورگر تو پشتیبانی نمی‌شود"); }
    finally { tmp.close(); }
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
    const s = off.createBufferSource(); s.buffer = dec; s.connect(off.destination); s.start();
    const x = (await off.startRendering()).getChannelData(0).slice();
    let L = chosen, mi = modelIndexOf(chosen);
    if (auto()) {
      status("تشخیص زبان فایل…");
      await lidBoot();
      let r = null, first = null;
      const sp = speechOnly(x).length / 16000;
      for (const [sec, minP] of [[Math.min(30, sp), 0.6], ...[...LID_AT].reverse()]) {
        if (sec < 0.5) continue;
        r = await verdict(x, sec, minP);
        first = first || r;
        if (r?.sure) break;
      }
      if (r?.sure && r.lang in MODEL_OF) { L = r.lang; saveLang(L); }
      else { const t = first ? likeliest(first) : null; L = t && t.p >= LID_MOVE ? t.lang : lastLang(); }
      mi = MODEL_OF[L];
    }
    await getModel(mi);
    const file = MODELS[mi].file;
    status("در حال تبدیل…");
    worker.postMessage({ type: "file", file, x, lang: code(file, L) }, [x.buffer]);
  } catch (err) { $("dl").hidden = true; setBusy(false); status(err.message); }
}

/* ---------------- export ---------------- */
function wav(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), b = new DataView(new ArrayBuffer(44 + 2 * n));
  const str = (o, t) => [...t].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF"); b.setUint32(4, 36 + 2 * n, true); str(8, "WAVEfmt "); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true); b.setUint32(28, 32000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, 2 * n, true);
  let o = 44;
  for (const c of chunks) for (const v of c) { b.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true); o += 2; }
  return new Blob([b], { type: "audio/wav" });
}
function download(blob, ext) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `avanevis-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.${ext}`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
// subtitles of the last recording / file: a new line at a sentence end, a pause, or 10 words
function srt(words) {
  const cues = [];
  let cur = [];
  const push = () => { if (cur.length) cues.push(cur); cur = []; };
  for (const w of words) {
    if (/^\n+$/.test(w.text)) { push(); continue; }
    if (cur.length && !w.join && (w.start - cur[cur.length - 1].end > 0.8 || cur.length >= 10)) push();
    cur.push(w);
    if (/[.!?؟۔।。？！]$/.test(w.text)) push();
  }
  push();
  const t = s => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace(".", ",");
  return cues.map((c, i) => `${i + 1}\n${t(c[0].start)} --> ${t(c[c.length - 1].end)}\n${joinWords(c)}\n`).join("\n");
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const a = document.createElement("textarea"); a.value = text; document.body.append(a); a.select();
    const ok = document.execCommand("copy"); a.remove();
    if (!ok) { toast("کپی نشد"); return; }
  }
  toast("کپی شد ✅");
}
const need = fn => () => { const t = fullText(); if (!t) toast("هنوز متنی نیست"); else fn(t); };

/* ---------------- history (this device only) ---------------- */
function history_() { try { return JSON.parse(store.get("history", "[]")); } catch { return []; } }
function addHistory(words) {
  const text = joinWords(words || []).trim();
  if (!text) return;
  const h = history_();
  if (h[0]?.text === text) return;
  h.unshift({ text, at: Date.now() });
  store.set("history", JSON.stringify(h.slice(0, 50)));
}
function renderHistory() {
  const h = history_();
  $("histList").innerHTML = h.length ? h.map((e, i) => `<button class="item" data-i="${i}"><span class="grow"><span class="clip">${esc(e.text)}</span><small>${new Date(e.at).toLocaleString("fa-IR")} · بزن تا کپی شود</small></span></button>`).join("") : '<p class="hint">هنوز چیزی ثبت نشده.</p>';
}

/* ---------------- sheets ---------------- */
function openSheet(id) { closeSheets(); $("shade").hidden = false; $(id).hidden = false; $(id).querySelector(".close").focus(); }
function closeSheets() { $("shade").hidden = true; document.querySelectorAll(".sheet").forEach(s => s.hidden = true); }
function renderLangs(q = "") {
  q = q.trim().toLowerCase();
  const all = MODELS.flatMap(m => m.langs.map(l => ({ l, mb: m.mb, fa: faName(l), own: nativeName(l) })));
  all.sort((a, b) => (b.l === "fa") - (a.l === "fa") || a.fa.localeCompare(b.fa, "fa"));
  $("langList").innerHTML = all.filter(x => !q || (x.fa + " " + x.own + " " + x.l).toLowerCase().includes(q))
    .map(x => `<button class="item${x.l === chosen ? " on" : ""}" data-l="${esc(x.l)}"><span><b>${esc(x.fa)}</b><small>${esc(x.own)}</small></span><small>${fa(x.mb)} مگابایت</small></button>`).join("") || '<p class="hint">چیزی پیدا نشد.</p>';
}
async function renderModels() {
  const cache = await openCache();
  const keys = cache ? (await cache.keys()).map(r => decodeURIComponent(r.url.split("/model-cache/")[1])) : [];
  $("modelList").innerHTML = keys.length ? keys.map(k => {
    const m = MODELS.find(x => x.file === k);
    return `<div class="item"><span><b>${esc(m ? m.langs.slice(0, 3).map(faName).join("، ") : k)}</b><small>${m ? fa(m.mb) + " مگابایت" : ""}</small></span><button class="ic sm" data-del="${esc(k)}">حذف</button></div>`;
  }).join("") : '<p class="hint">هنوز مدلی ذخیره نشده.</p>';
}
$("importModel").onchange = async () => {
  const f = $("importModel").files[0]; $("importModel").value = "";
  if (!f) return;
  const M = MODELS.find(m => f.name.startsWith(m.file));
  if (!M) { toast("نام فایل باید مثل fa.tzf.gz باشد"); return; }
  const cache = await openCache();
  if (!cache) { toast("ذخیره‌سازی در این مرورگر ممکن نیست"); return; }
  try { await gunzip(await f.arrayBuffer()); await cache.put(cacheKey(M.file), new Response(f)); toast("مدل اضافه شد ✅"); renderModels(); }
  catch { toast("فایل خراب است یا ذخیره نشد"); }
};

/* ---------------- visualizer ---------------- */
let level = 0, smooth = 0;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
function draw(t) {
  const c = $("viz"), g = c.getContext("2d"), R = c.width / 2, N = 72;
  smooth += (level - smooth) * 0.2; level *= 0.94;
  document.querySelector(".orbwrap").style.setProperty("--lvl", smooth.toFixed(3));
  g.clearRect(0, 0, c.width, c.height);
  g.save(); g.translate(R, R); g.lineCap = "round"; g.lineWidth = 5;
  for (let i = 0; i < N; i++) {
    const wave = reduce ? 0.5 : (Math.sin(i * 0.55 + t / 260) + Math.sin(i * 0.23 - t / 410) + 2) / 4;
    const len = 5 + wave * (9 + smooth * 105), r = R * 0.52;
    g.save(); g.rotate(i / N * Math.PI * 2);
    g.strokeStyle = `hsla(${recording ? 340 + wave * 35 : 255 + Math.sin(i / N * Math.PI * 2 + t / 1500) * 65}, 95%, 66%, ${0.3 + wave * 0.6})`;
    g.beginPath(); g.moveTo(0, -r); g.lineTo(0, -r - len); g.stroke(); g.restore();
  }
  g.restore();
  requestAnimationFrame(draw);
}

/* ---------------- wiring ---------------- */
$("mic").onclick = () => recording ? stopMic() : startMic();
$("file").onchange = () => { const f = $("file").files[0]; $("file").value = ""; if (f) transcribeFile(f); };
addEventListener("dragover", e => { e.preventDefault(); $("drop").classList.add("over"); });
addEventListener("dragleave", e => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
addEventListener("drop", e => { e.preventDefault(); $("drop").classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) transcribeFile(f); });
addEventListener("keydown", e => {
  if (e.key === "Escape") closeSheets();
  if (e.code === "Space" && $("shade").hidden && !/INPUT|TEXTAREA|BUTTON|VIDEO/.test(document.activeElement.tagName)) { e.preventDefault(); if (!$("mic").disabled) $("mic").click(); }
});
document.querySelectorAll(".chip[data-lang]").forEach(c => c.onclick = () => setChoice(c.dataset.lang));
$("langBtn").onclick = () => { $("langSearch").value = ""; renderLangs(); openSheet("langSheet"); };
$("langSearch").oninput = () => renderLangs($("langSearch").value);
$("langList").onclick = e => { const b = e.target.closest("[data-l]"); if (b) { setChoice(b.dataset.l); closeSheets(); } };
$("histBtn").onclick = () => { renderHistory(); openSheet("histSheet"); };
$("histList").onclick = e => { const b = e.target.closest("[data-i]"); if (b) copy(history_()[+b.dataset.i].text); };
$("histClear").onclick = () => { if (confirm("همه‌ی تاریخچه پاک شود؟")) { store.set("history", "[]"); renderHistory(); } };
$("modelsBtn").onclick = () => { renderModels(); openSheet("modelSheet"); };
$("modelList").onclick = async e => { const b = e.target.closest("[data-del]"); if (b) { await (await openCache())?.delete(cacheKey(b.dataset.del)); renderModels(); } };
$("shade").onclick = closeSheets;
document.querySelectorAll(".close").forEach(b => b.onclick = closeSheets);
$("copy").onclick = need(copy);
$("share").onclick = need(t => navigator.share ? navigator.share({ text: t }).catch(() => {}) : copy(t));
$("txt").onclick = need(t => download(new Blob(["\ufeff" + t], { type: "text/plain;charset=utf-8" }), "txt"));
$("srt").onclick = () => { const s = srt(paras[lastPara] || []); if (!s) toast("هنوز متنی نیست"); else download(new Blob(["\ufeff" + s], { type: "application/x-subrip" }), "srt"); };
$("save").onclick = () => download(wav(recAudio), "wav");
$("clear").onclick = () => { if (working && !recording) toast("صبر کن تبدیل تمام شود"); else clearText(); };
$("out").addEventListener("scroll", () => { const o = $("out"); follow = o.scrollTop + o.clientHeight >= o.scrollHeight - 40; });
$("out").addEventListener("click", e => {
  const w = e.target.closest(".w.click"); if (!w) return;
  const pl = $("player"), t = +w.dataset.t;
  if (pl.dataset.p !== w.dataset.p) {
    pl.src = paraSrc[+w.dataset.p]; pl.dataset.p = w.dataset.p; pl.style.display = "block";
    pl.addEventListener("loadedmetadata", () => { pl.currentTime = t; pl.play(); }, { once: true });
  } else { pl.currentTime = t; pl.play(); }
});
$("player").addEventListener("timeupdate", () => {
  const pl = $("player"), t = pl.currentTime; let cur = null;
  frozenEl.querySelectorAll(".w.click").forEach(w => { w.classList.remove("now"); if (w.dataset.p === pl.dataset.p && +w.dataset.t <= t) cur = w; });
  cur?.classList.add("now");
});

let fontSize = +store.get("fs", "18");
const setFont = n => { fontSize = Math.max(14, Math.min(32, n)); $("out").style.setProperty("--fs", fontSize + "px"); store.set("fs", fontSize); };
$("bigger").onclick = () => setFont(fontSize + 2);
$("smaller").onclick = () => setFont(fontSize - 2);
const setTheme = t => { document.documentElement.dataset.theme = t; store.set("theme", t); document.querySelector('meta[name="theme-color"]').content = t === "light" ? "#f4f2fc" : "#07060f"; };
$("themeBtn").onclick = () => setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
addEventListener("pointermove", e => { if (e.pointerType === "mouse") { const s = document.querySelector(".spot").style; s.setProperty("--mx", e.clientX + "px"); s.setProperty("--my", e.clientY + "px"); } });
const net = () => $("net").textContent = navigator.onLine ? "روی دستگاه تو" : "حالت آفلاین";
addEventListener("online", net); addEventListener("offline", net);

/* ---------------- install ---------------- */
let installPrompt = null;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
if (standalone) $("installBtn").hidden = true;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; });
addEventListener("appinstalled", () => { $("installBtn").hidden = true; toast("نصب شد 🎉"); });
$("installBtn").onclick = async () => {
  if (!installPrompt) { openSheet("installSheet"); return; }
  installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null;
};

setTheme(store.get("theme", matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));
setFont(fontSize); setChoice(chosen); show(); net();
requestAnimationFrame(draw);

// GitHub Pages can't send the headers that WebAssembly threads need: sw.js adds them; the first visit reloads once
if (window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    if (self.crossOriginIsolated) return;
    let tried = false;
    try { tried = sessionStorage.getItem("avanevis.coi") === "1"; sessionStorage.setItem("avanevis.coi", "1"); } catch { tried = true; }
    if (!tried) location.reload();
  }).catch(err => console.warn("sw.js:", err));
  navigator.storage?.persist?.().catch(() => {});
}
boot().catch(err => status("راه‌اندازی نشد: " + err.message));
