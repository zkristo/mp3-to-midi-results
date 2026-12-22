// mp3tomidi results page. Built by mp3tomidi/site.py; no build step here.
//
// Songs are encrypted with AES-256-GCM, the key derived from a password with
// PBKDF2-SHA256 (parameters in crypto.json). The key is derived here, in the
// browser, and a file is fetched and decrypted only when it is played or
// downloaded. The password is kept in sessionStorage (this tab) and nowhere else.

const state = { crypto: null, key: null, urls: new Map() };
const app = document.getElementById("app");
const PW_KEY = "mp3tomidi-pw";

// ---------------------------------------------------------------- helpers

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) e.append(c);
  return e;
}

async function getJSON(path) {
  const r = await fetch(path, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ----------------------------------------------------------------- crypto

async function deriveKey(password) {
  const base = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64(state.crypto.salt), iterations: state.crypto.iterations,
      hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}

// IV (12 bytes) + ciphertext, as site.Crypto.encrypt writes it.
async function decrypt(buf, key = state.key) {
  const b = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12) }, key, b.slice(12));
}

async function unlock(password) {
  if (!state.crypto) return false;
  const key = await deriveKey(password);
  try {
    const ok = new TextDecoder().decode(await decrypt(b64(state.crypto.check), key));
    if (ok !== "mp3tomidi-ok") return false;
  } catch {
    return false;   // AES-GCM refuses a wrong key: that is the password check
  }
  state.key = key;
  sessionStorage.setItem(PW_KEY, password);
  return true;
}

async function fileBytes(f) {
  const r = await fetch(f.path);
  if (!r.ok) throw new Error(`${f.path}: HTTP ${r.status}`);
  const buf = await r.arrayBuffer();
  return f.enc ? decrypt(buf) : buf;
}

async function fileURL(f) {
  if (!f.enc) return f.path;
  if (state.urls.has(f.path)) return state.urls.get(f.path);
  if (!state.key) throw new Error("locked");
  const url = URL.createObjectURL(new Blob([await fileBytes(f)], { type: f.type }));
  state.urls.set(f.path, url);
  return url;
}

// ---------------------------------------------------------------- widgets

// A button that becomes an audio player: nothing is fetched or decrypted
// until it is pressed, so opening a page with 40 tracks costs nothing.
function player(f, onReady = null) {
  if (!f) return el("span", { class: "muted" }, "–");
  const box = el("div", { class: "player" });
  const load = async () => {
    btn.disabled = true;
    btn.textContent = f.enc ? "Decrypting…" : "Loading…";
    try {
      const audio = el("audio", { controls: "", src: await fileURL(f) });
      box.replaceChildren(audio);
      if (onReady) onReady(audio);
      audio.play().catch(() => {});
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "▶ Listen";
      box.append(el("span", { class: "error" }, ` ${e.message}`));
    }
  };
  const btn = el("button", { onclick: load }, "▶ Listen");
  btn.onclickAsync = load;          // lets the chord timeline start the original
  box.append(btn);
  return box;
}

function download(f) {
  if (!f) return el("span", { class: "dl" });   // keeps the row's third column
  return el("a", {
    class: "btn dl", href: f.enc ? "#" : f.path, download: f.name,
    onclick: async (ev) => {
      if (!f.enc) return;
      ev.preventDefault();
      const a = el("a", { href: await fileURL(f), download: f.name });
      document.body.append(a);
      a.click();
      a.remove();
    },
  }, "MIDI ⬇");
}

// Key and chords as a strip: a box per chord, as wide as it lasts, the key
// above it. Clicking a chord plays the original from there; while the
// original plays, the chord under the playhead is highlighted.
const PX_PER_S = 40;
const keyLabel = (k) => (k.endsWith("m") ? `${k.slice(0, -1)} minor` : `${k} major`);
const SOURCE = { mix: "the whole song", yourmt3: "YourMT3", bsroformer_sw: "BS-RoFormer",
                 basic_pitch: "Basic Pitch", demucs_6s: "Demucs" };
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

function timeline(f, original) {
  const box = el("div", { class: "card timeline" }, el("span", { class: "muted" }, "Loading chords…"));
  (async () => {
    const data = JSON.parse(new TextDecoder().decode(await fileBytes(f)));
    const segs = data.segments.filter((s) => s.end > s.start);
    const end = Math.max(...segs.map((s) => s.end));
    const strip = el("div", { class: "strip", style: `width:${Math.ceil(end * PX_PER_S)}px` });
    let key = null;
    for (const s of segs) {
      if (s.key_name !== key) {
        strip.append(el("div", { class: "key", style: `left:${s.start * PX_PER_S}px` }, keyLabel(s.key_name)));
        key = s.key_name;
      }
      if (!s.chord) continue;
      // A label is never cut short -- "F#m" clipped to "F#" reads as another
      // chord. Narrow boxes get the name only, smaller; the narrowest, none
      // (the tooltip still has it).
      const w = Math.max(6, (s.end - s.start) * PX_PER_S - 2);
      const size = w >= 46 ? "" : w >= 26 ? "narrow" : "tiny";
      strip.append(el("button", {
        class: `chord ${size}`, title: `${fmtTime(s.start)} · ${s.chord} (${s.roman}) in ${keyLabel(s.key_name)}`,
        style: `left:${s.start * PX_PER_S}px;width:${w}px`,
        "data-start": s.start, "data-end": s.end,
        onclick: () => original.seek(s.start),
      }, size === "tiny" ? null : el("b", {}, s.chord), size ? null : el("small", {}, s.roman)));
    }
    for (let t = 0; t < end; t += 10)
      strip.append(el("span", { class: "tick", style: `left:${t * PX_PER_S}px` }, fmtTime(t)));
    const keys = [...new Set(segs.map((s) => s.key_name))];
    box.replaceChildren(
      el("div", { class: "timeline-head" }, el("strong", {}, `Key & chords · ${keys.map(keyLabel).join(" → ")}`),
         el("div", { class: "muted" }, `Read from ${(data.from || []).map((x) => SOURCE[x] || x).reverse()
            .join(" on ")}. Click a chord to hear the original from there.`)),
      el("div", { class: "scroller" }, strip));
    original.onTime((t) => {
      for (const b of strip.querySelectorAll(".chord")) {
        const on = t >= +b.dataset.start && t < +b.dataset.end;
        if (on && !b.classList.contains("now")) b.scrollIntoView({ block: "nearest", inline: "center" });
        b.classList.toggle("now", on);
      }
    });
  })().catch((e) => box.replaceChildren(el("span", { class: "error" }, `Chords: ${e.message}`)));
  return box;
}

// The original's player, with what the timeline needs: seek and time updates.
function originalPlayer(f) {
  const listeners = [];
  let audio = null;
  const node = player(f, (a) => {
    audio = a;
    a.addEventListener("timeupdate", () => listeners.forEach((fn) => fn(a.currentTime)));
  });
  return {
    node,
    onTime: (fn) => listeners.push(fn),
    seek: async (t) => {
      if (!audio) await node.querySelector("button").onclickAsync();
      audio.currentTime = t;
      audio.play().catch(() => {});
    },
  };
}

function lockBox(onOpen) {
  const input = el("input", { type: "password", placeholder: "password",
                              autocomplete: "current-password" });
  const msg = el("span", { class: "error" });
  const go = async (ev) => {
    ev.preventDefault();
    msg.textContent = "";
    if (await unlock(input.value)) onOpen();
    else msg.textContent = "Wrong password.";
  };
  return el("form", { class: "card lock", onsubmit: go },
    el("span", {}, "🔒 This song is encrypted."), input,
    el("button", { class: "primary", type: "submit" }, "Unlock"), msg);
}

// Only one track plays at a time.
document.addEventListener("play", (ev) => {
  for (const a of document.querySelectorAll("audio")) if (a !== ev.target) a.pause();
}, true);

// ------------------------------------------------------------------ views

const SIDE = "side by side";      // site.side_by_side: versions of a song, not an experiment

const runTitle = (r, songs) => r.kind === SIDE ? `${songs.join(", ")}: versions side by side` : r.id;

const runFacts = (kind, built, tracks, s) =>
  [kind || "run", `built ${built}`, `${tracks} track${tracks === 1 ? "" : "s"}`,
   s.usable === undefined || s.usable === null ? null : `${s.usable} results, ${s.failures} failures`]
    .filter(Boolean).join(" · ");

async function home() {
  const index = await getJSON("index.json");
  app.replaceChildren(
    el("h1", {}, "Runs"),
    el("p", { class: "muted" }, "Each run of the pipeline, newest first."),
    el("div", { class: "runs" }, index.runs.map((r) =>
      el("a", { class: "card", href: `#/run/${encodeURIComponent(r.id)}` },
        el("strong", {}, runTitle(r, r.songs)),
        el("div", { class: "muted" }, runFacts(r.kind, r.built, r.tracks, r)),
        r.songs.length && r.kind !== SIDE ? el("div", {}, "Songs: " + r.songs.join(", ")) : null))));
}

function songView(song, side) {
  const sec = el("section", { class: "song" }, el("h2", {}, song.title));
  if (song.encrypted && !state.key) {
    sec.append(lockBox(() => route()));
    return sec;
  }
  const original = originalPlayer(song.original);
  sec.append(el("div", { class: "card" },
    el("div", { class: "row" }, el("span", { class: "label" }, "Original"),
       original.node, download(null))));
  if (song.chords) sec.append(timeline(song.chords, original));

  if (song.full.length) {
    sec.append(el("h3", {}, "All instruments together"),
      el("p", { class: "muted" }, side
        ? "The whole song as each version writes it, the MIDI played back with the same sounds."
        : "The combined MIDI of each combination, rendered back to audio."),
      el("div", { class: "card" }, song.full.map((r) =>
        el("div", { class: "row" }, el("span", { class: "label" }, r.label),
           player(r.audio), download(r.midi)))));
  }

  sec.append(el("h3", {}, "Per instrument"),
    el("p", { class: "muted" }, side
      ? "First the instrument as separated from the song, then each version's MIDI for it."
      : "The separated stem first, then the MIDI made from it by " +
        "each model. “our pick” marks what `mp3tomidi run` uses, chosen on RWC-P (98 real pop songs)."));
  for (const s of song.stems) {
    sec.append(el("div", { class: "card stem" },
      el("h3", {}, el("span", { class: "stem-name" }, s.stem),
         s.stem === "vocals" && !side ? el("span", { class: "note" },
           "on RWC-P's real singing: YourMT3 0.558, Basic Pitch 0.326 (onset F1)") : null),
      s.rows.map((r) =>
        el("div", { class: `row ${r.kind === "stem" ? "stem-audio" : ""}` },
          el("span", { class: "label" }, r.label,
             r.best ? el("span", { class: "badge" }, "our pick") : null),
          player(r.audio), download(r.midi)))));
  }
  return sec;
}

async function runView(id) {
  const m = await getJSON(`runs/${encodeURIComponent(id)}/manifest.json`);
  const s = m.summary || {};
  const report = el("div", { class: "report-wrap" });
  report.innerHTML = m.report_html;   // generated by site.md_to_html, which escapes all text
  app.replaceChildren(
    el("p", {}, el("a", { href: "#/" }, "← all runs")),
    el("h1", {}, runTitle(m, m.songs.map((x) => x.title))),
    el("p", { class: "muted" }, runFacts(m.kind, m.built, (s.tracks || []).length, s)),
    ...m.songs.map((x) => songView(x, m.kind === SIDE)),   // replaceChildren does not flatten arrays, unlike el()
    el("details", { class: "report", open: m.songs.length ? null : "" },
      el("summary", {}, m.kind === SIDE ? "Which model wrote what, and how many notes"
        : "Full report (scores, cost, failures)"), report));
}

async function route() {
  const m = location.hash.match(/^#\/run\/(.+)$/);
  try {
    if (m) await runView(decodeURIComponent(m[1]));
    else await home();
  } catch (e) {
    app.replaceChildren(el("p", { class: "error" }, `Could not load: ${e.message}`));
  }
}

async function start() {
  try {
    state.crypto = await getJSON("crypto.json");
  } catch {
    state.crypto = null;   // a site without encrypted songs
  }
  const saved = sessionStorage.getItem(PW_KEY);
  if (saved && !(await unlock(saved))) sessionStorage.removeItem(PW_KEY);
  window.addEventListener("hashchange", route);
  route();
}

start();
