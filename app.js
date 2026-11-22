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

async function fileURL(f) {
  if (!f.enc) return f.path;
  if (state.urls.has(f.path)) return state.urls.get(f.path);
  if (!state.key) throw new Error("locked");
  const r = await fetch(f.path);
  if (!r.ok) throw new Error(`${f.path}: HTTP ${r.status}`);
  const url = URL.createObjectURL(new Blob([await decrypt(await r.arrayBuffer())], { type: f.type }));
  state.urls.set(f.path, url);
  return url;
}

// ---------------------------------------------------------------- widgets

// A button that becomes an audio player: nothing is fetched or decrypted
// until it is pressed, so opening a page with 40 tracks costs nothing.
function player(f) {
  if (!f) return el("span", { class: "muted" }, "–");
  const box = el("div", { class: "player" });
  const btn = el("button", {
    onclick: async () => {
      btn.disabled = true;
      btn.textContent = f.enc ? "Decrypting…" : "Loading…";
      try {
        const audio = el("audio", { controls: "", src: await fileURL(f) });
        box.replaceChildren(audio);
        audio.play().catch(() => {});
      } catch (e) {
        btn.disabled = false;
        btn.textContent = "▶ Listen";
        box.append(el("span", { class: "error" }, ` ${e.message}`));
      }
    },
  }, "▶ Listen");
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

async function home() {
  const index = await getJSON("index.json");
  app.replaceChildren(
    el("h1", {}, "Runs"),
    el("p", { class: "muted" }, "Each run of the pipeline, newest first."),
    el("div", { class: "runs" }, index.runs.map((r) =>
      el("a", { class: "card", href: `#/run/${encodeURIComponent(r.id)}` },
        el("strong", {}, r.id),
        el("div", { class: "muted" },
          `${r.kind || "run"} · built ${r.built} · ${r.tracks} tracks · ` +
          `${r.usable} results, ${r.failures} failures`),
        r.songs.length ? el("div", {}, "Songs: " + r.songs.join(", ")) : null))));
}

function songView(song) {
  const sec = el("section", { class: "song" }, el("h2", {}, song.title));
  if (song.encrypted && !state.key) {
    sec.append(lockBox(() => route()));
    return sec;
  }
  sec.append(el("div", { class: "card" },
    el("div", { class: "row" }, el("span", { class: "label" }, "Original"),
       player(song.original), download(null))));

  if (song.full.length) {
    sec.append(el("h3", {}, "All instruments together"),
      el("p", { class: "muted" }, "The combined MIDI of each combination, rendered back to audio."),
      el("div", { class: "card" }, song.full.map((r) =>
        el("div", { class: "row" }, el("span", { class: "label" }, r.label),
           player(r.audio), download(r.midi)))));
  }

  sec.append(el("h3", {}, "Per instrument"),
    el("p", { class: "muted" }, "The separated stem first, then the MIDI made from it by " +
      "each model. “best on BabySlakh” marks the highest note-onset F1 there."));
  for (const s of song.stems) {
    sec.append(el("div", { class: "card stem" },
      el("h3", {}, el("span", { class: "stem-name" }, s.stem),
         s.stem === "vocals" ? el("span", { class: "note" },
           "no ground truth (BabySlakh has no vocals): judge by ear") : null),
      s.rows.map((r) =>
        el("div", { class: `row ${r.kind === "stem" ? "stem-audio" : ""}` },
          el("span", { class: "label" }, r.label,
             r.best ? el("span", { class: "badge" }, "best on BabySlakh") : null),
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
    el("h1", {}, m.id),
    el("p", { class: "muted" },
      `${m.kind || "run"} · built ${m.built} · ${(s.tracks || []).length} tracks · ` +
      `${s.usable} results, ${s.failures} failures`),
    ...m.songs.map(songView),   // replaceChildren does not flatten arrays, unlike el()
    el("details", { class: "report", open: m.songs.length ? null : "" },
      el("summary", {}, "Full report (scores, cost, failures)"), report));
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
