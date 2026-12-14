// Логика сайта GameDev Digest для заранее собранных страниц выпусков.
// Текст выпуска уже лежит в #digest (его запекает scripts/build_feed.py), сеть для чтения не нужна.
// Скрипт добавляет: переключатель выпусков, память чтения, оценки, показ архивных выпусков (только .md).
"use strict";

const REPO = "lekta/gamedev_digest";
const BRANCH = "master";
const SHOWN = 10; // сколько последних выпусков в переключателе
const VOTE_API = "https://likes-api.zopa.workers.dev"; // API лайков/дизлайков
const MARKED_URL = "https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js";

const DOC = document.documentElement;
const ROOT = DOC.dataset.root || "";        // "" на главной, "../" на странице digests/ДАТА.html
const PAGE_DATE = DOC.dataset.date;         // дата запечённого в страницу выпуска
const IS_HOME = DOC.dataset.home === "1";   // главная (index.html)
const HOME_URL = ROOT || "./";              // адрес главной относительно текущей страницы
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Короткий стабильный хеш заголовка (djb2) → id новости "дата_хеш".
// Переживает перестановку новостей; меняется, только если переписать сам заголовок.
function voteId(date, headline) {
  let h = 5381;
  const s = headline.trim();
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return date + "_" + h.toString(36);
}

// Вешает 👍/👎 со счётчиками под каждую новость выпуска: и «Главное» (h3), и «по диагонали» (пункты списка).
async function attachVotes(date) {
  const digest = document.getElementById("digest");
  const bars = {};
  const paint = (id, likes, dislikes, my) => {
    const b = bars[id];
    if (!b) return;
    b.like.querySelector(".n").textContent = likes;
    b.dislike.querySelector(".n").textContent = dislikes;
    b.like.classList.toggle("on", my === 1);
    b.dislike.classList.toggle("on", my === -1);
  };

  const addBar = (headline, place) => {
    const id = voteId(date, headline);
    const bar = document.createElement("div");
    bar.className = "votes";
    bar.innerHTML =
      '<button class="v like" type="button"><span class="ic">👍</span><span class="n">0</span></button>' +
      '<button class="v dislike" type="button"><span class="ic">👎</span><span class="n">0</span></button>';
    place(bar);
    const like = bar.querySelector(".like"), dislike = bar.querySelector(".dislike");
    bars[id] = { like, dislike };
    const vote = async value => {
      try {
        const r = await fetch(VOTE_API + "/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemId: id, value })
        });
        if (!r.ok) return;
        const d = await r.json();
        paint(id, d.likes, d.dislikes, d.my);
      } catch {}
    };
    like.onclick = () => vote(1);
    dislike.onclick = () => vote(-1);
  };

  // «Главное» — заголовки h3: бар в конец блока, перед следующим заголовком/разделителем
  digest.querySelectorAll("h3").forEach(h => {
    addBar(h.textContent, bar => {
      let stop = null;
      for (let el = h.nextElementSibling; el; el = el.nextElementSibling) {
        if (el.tagName === "H3" || el.tagName === "H2" || el.tagName === "HR") { stop = el; break; }
      }
      stop ? digest.insertBefore(bar, stop) : digest.appendChild(bar);
    });
  });

  // «По диагонали» — пункты верхнего списка: заголовок в жирном, бар внутрь пункта.
  // Списки ДО разделителя <hr> — это части блоков «Главного» (буллеты внутри новости),
  // они не отдельные новости и оценку не получают: у главного блока свой бар от h3.
  const hr = digest.querySelector(":scope > hr");
  digest.querySelectorAll(":scope > ul > li").forEach(li => {
    if (hr && (hr.compareDocumentPosition(li.parentElement) & Node.DOCUMENT_POSITION_PRECEDING)) return;
    const headline = (li.querySelector("strong") || li).textContent;
    addBar(headline, bar => li.appendChild(bar));
  });

  if (!Object.keys(bars).length) return;

  // подтянуть текущие счётчики и мой голос одним запросом на весь выпуск
  try {
    const r = await fetch(VOTE_API + "/counts?date=" + date, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    for (const id in bars) {
      const it = d.items[id] || { likes: 0, dislikes: 0, my: 0 };
      paint(id, it.likes, it.dislikes, it.my);
    }
  } catch {}
}

// fetch с таймаутом: на слабой мобильной сети запрос может повиснуть навсегда,
// и страница вечно «загружает» без ошибки
async function fetchT(url, opts = {}, ms = 10000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === "AbortError" ? "таймаут " + url : e.message); }
  finally { clearTimeout(t); }
}

const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/digests/`;

const nav = document.getElementById("issues");
const digest = document.getElementById("digest");
const statusEl = document.getElementById("status");

// Запечённый выпуск — до навешивания оценок, чтобы вернуть его без перезагрузки
const bakedHTML = digest.innerHTML;
const bakedTitle = document.title;

// Память чтения: на каком месте остановился в каждом выпуске и какие выпуски дочитаны.
// localStorage — данные не покидают браузер, на сервер ничего не уходит, cookies нет.
// Нужна потому, что мобильный Chrome выгружает вкладку и при возврате грузит страницу с нуля.
const mem = {
  get(k, d) { try { const v = localStorage.getItem("gd_" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("gd_" + k, JSON.stringify(v)); } catch {} }
};
if ("scrollRestoration" in history) history.scrollRestoration = "manual"; // место восстанавливаем сами

let ready = false;      // выпуск отрисован и место восстановлено — можно запоминать прокрутку
let touched = false;    // читатель уже сам двигал страницу после загрузки выпуска
let current = null;     // дата выпуска на экране
let baked = false;      // на экране запечённый выпуск страницы (а не подгруженный архивный)
let dates = [];         // все выпуски, свежие первыми
let pages = [];         // выпуски, у которых есть собранная страница digests/ДАТА.html
let offset = 0;         // с какого выпуска (от самого свежего) начинается окно кнопок
let token = 0;          // номер последнего показа: защита от гонки «пока грузился — открыли другой»

// Место = номер верхнего видимого блока выпуска + сколько пикселей от него уже прокручено.
// Пиксели от начала страницы не годятся: картинки и кнопки оценок догружаются и сдвигают текст.
function savePos() {
  if (!ready || !current) return;
  const date = current, pos = mem.get("pos", {});
  const box = digest.getBoundingClientRect();
  if (box.bottom < innerHeight + 60) {            // дочитал до конца
    const read = mem.get("read", []);
    if (!read.includes(date)) { read.push(date); mem.set("read", read.sort().slice(-120)); }
    delete pos[date];
  } else if (box.top > -40) {
    return;                                       // у шапки (например, пришёл переключить выпуск) — прежнее место не трогаем
  } else {
    const kids = digest.children;
    let i = 0;
    while (i < kids.length - 1 && kids[i].getBoundingClientRect().bottom <= 0) i++;
    pos[date] = [i, Math.round(-kids[i].getBoundingClientRect().top)];
  }
  const keep = Object.keys(pos).sort().slice(-30);
  mem.set("pos", Object.fromEntries(keep.map(k => [k, pos[k]])));
  markNav();
}
function restorePos() {
  if (!current) return;
  const p = mem.get("pos", {})[current];
  const el = p && digest.children[p[0]];
  if (el) window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top + p[1]);
}
// Отметки в переключателе: дочитанные приглушены, начатые и недочитанные подчёркнуты
function markNav() {
  const read = mem.get("read", []), pos = mem.get("pos", {});
  nav.querySelectorAll("button[data-date]").forEach(b => {
    b.classList.toggle("read", read.includes(b.dataset.date));
    b.classList.toggle("last", b.dataset.date in pos);
  });
}
let saveTimer = 0;
window.addEventListener("scroll", () => { clearTimeout(saveTimer); saveTimer = setTimeout(savePos, 250); }, { passive: true });
document.addEventListener("visibilitychange", () => { if (document.hidden) savePos(); });
window.addEventListener("pagehide", savePos);
window.addEventListener("pageshow", e => { if (e.persisted) markNav(); }); // возврат «назад» из кэша страниц
["touchstart", "wheel", "keydown", "mousedown"].forEach(ev =>
  window.addEventListener(ev, () => { touched = true; }, { passive: true }));

// Картинок в выпуске 1–3, грузятся сразу: ленивая догрузка сдвигала бы текст после восстановления места.
// Пока читатель сам не тронул страницу — после каждой картинки возвращаем его на сохранённое место.
function setupImages(date) {
  const settle = () => { if (!touched && date === current) restorePos(); };
  digest.querySelectorAll("img").forEach(img => {
    img.onload = settle;
    img.onerror = () => { img.remove(); settle(); }; // не загрузилась — тихо убрать, без битых квадратов
    if (img.complete && img.naturalWidth === 0) img.remove(); // упала ещё до запуска скрипта
  });
}


// Финал — всё после второго разделителя; в старых выпусках — от заголовка «На горизонте» / «На разбор дальше».
// Его приглушаем, а подпись ведущего (последний абзац из одного курсива) уводим вправо.
// Запечённые страницы получают эти классы при сборке (scripts/build_feed.py); здесь — для архивных .md.
function decorate() {
  const hrs = digest.querySelectorAll(":scope > hr");
  const hz = hrs.length > 1 ? hrs[hrs.length - 1]
    : [...digest.querySelectorAll("h2")].find(h => /горизонте|разбор/i.test(h.textContent));
  for (let el = hz; el; el = el.nextElementSibling) el.classList.add("outro");
  const sign = digest.lastElementChild;
  if (sign && sign.tagName === "P" && sign.children.length === 1 && sign.firstElementChild.tagName === "EM"
      && sign.textContent.trim() === sign.firstElementChild.textContent.trim()) sign.classList.add("sign");
}

const titleOf = d => { const [y, m, dd] = d.split("-"); return `GameDev Digest — ${dd}.${m}.${y}`; };

// Адрес главной = последний выпуск без хеша; архивный выпуск — #ГГГГ-ММ-ДД.
// replaceState, а не pushState: в истории вкладки одна запись,
// и мобильный Chrome при восстановлении/перезапуске не может вернуть «застрявшую» дату.
function setHash(hash) {
  if (location.hash !== hash)
    history.replaceState(null, "", location.pathname + location.search + hash);
}

// Окно кнопок — туда, где открытая дата
function placeOffset() {
  const i = dates.indexOf(current);
  offset = i < 0 ? 0 : Math.floor(i / SHOWN) * SHOWN;
}

// Окно из SHOWN дат (свежие слева) + ««» — на 10 свежее, «»» — на 10 старше
function renderNav() {
  if (!dates.length) return; // список выпусков не загрузился — переключатель не рисуем
  nav.innerHTML = "";
  const newer = document.createElement("button");
  newer.className = "pg"; newer.textContent = "«"; newer.title = "На 10 выпусков свежее";
  newer.disabled = offset === 0;
  newer.onclick = () => { offset = Math.max(0, offset - SHOWN); renderNav(); };
  const older = document.createElement("button");
  older.className = "pg"; older.textContent = "»"; older.title = "На 10 выпусков старше";
  older.disabled = offset + SHOWN >= dates.length;
  older.onclick = () => { offset += SHOWN; renderNav(); };
  nav.appendChild(newer);
  dates.slice(offset, offset + SHOWN).forEach(date => {
    const b = document.createElement("button");
    const [y, m, d] = date.split("-");
    b.textContent = `${d}.${m}`;
    b.title = date;
    b.dataset.date = date;
    if (date === current) b.classList.add("active");
    b.onclick = () => go(date);
    nav.appendChild(b);
  });
  nav.appendChild(older);
  markNav();
}

// Куда ведёт дата из переключателя
function go(d) {
  if (d === PAGE_DATE && (IS_HOME || baked)) return showBaked();
  if (pages.includes(d)) {
    location.href = d === dates[0] && !IS_HOME ? HOME_URL : ROOT + "digests/" + d + ".html";
    return;
  }
  if (IS_HOME) return showArchive(d);
  location.href = HOME_URL + "#" + d; // архив без своей страницы открывает главная
}

// Вернуть запечённый выпуск страницы без перезагрузки
function showBaked() {
  token++;
  statusEl.textContent = "";
  if (IS_HOME) setHash("");
  if (baked && current === PAGE_DATE) return;
  savePos();             // место в выпуске, с которого уходим
  ready = false; touched = false;
  current = PAGE_DATE; baked = true;
  digest.innerHTML = bakedHTML;
  DOC.classList.remove("arch");
  document.title = bakedTitle;
  setupImages(current);
  attachVotes(current);  // кнопки оценок вставляются сразу — до восстановления места, номера блоков с ними
  placeOffset(); renderNav();
  restorePos();
  ready = true;
  markNav();
}

// Лениво подгрузить marked — нужен только для архивных выпусков, у которых нет собранной страницы
let markedP = null;
function loadMarked() {
  if (window.marked) return Promise.resolve();
  if (!markedP) {
    markedP = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      const t = setTimeout(() => reject(new Error("таймаут загрузки marked")), 10000);
      s.src = MARKED_URL;
      s.onload = () => { clearTimeout(t); window.marked ? resolve() : reject(new Error("marked не загрузился")); };
      s.onerror = () => { clearTimeout(t); reject(new Error("marked не загрузился")); };
      document.head.appendChild(s);
    });
    markedP.catch(() => { markedP = null; }); // при сбое следующая попытка загрузит заново
  }
  return markedP;
}

async function fetchMd(d) {
  try { // сначала свой сайт (на Pages — тот же домен)
    const r = await fetchT(ROOT + "digests/" + d + ".md");
    if (!r.ok) throw new Error();
    return await r.text();
  } catch { // локальный file:// или сбой — забрать с GitHub напрямую
    const r = await fetchT(RAW + d + ".md");
    if (!r.ok) throw new Error("GitHub: " + r.status);
    return await r.text();
  }
}

// Архивный выпуск (только .md) — динамически, только на главной
async function showArchive(d) {
  const my = ++token;
  setHash("#" + d);
  savePos();
  ready = false; touched = false;
  current = d; baked = false;
  placeOffset(); renderNav();
  statusEl.textContent = "Загружаю " + d + "…";
  let md;
  try {
    [, md] = await Promise.all([loadMarked(), fetchMd(d)]);
  } catch (e) {
    if (my === token) statusEl.textContent = "Не получилось загрузить " + d + ": " + e.message;
    return;
  }
  if (my !== token) return; // пока грузился этот выпуск, открыли другой
  digest.innerHTML = marked.parse(md);
  DOC.classList.remove("arch");
  decorate();
  setupImages(d);
  attachVotes(d);
  document.title = titleOf(d);
  statusEl.textContent = "";
  restorePos();
  ready = true;
  markNav();
}

// Главная с #датой: своя страница — перейти на неё, неизвестная дата — запечённый выпуск, иначе архив
function routeHash() {
  const h = location.hash.slice(1);
  if (!DATE_RE.test(h) || h === PAGE_DATE) return showBaked();
  if (h === current) return;
  if (pages.includes(h)) return location.replace(ROOT + "digests/" + h + ".html");
  if (dates.length && !dates.includes(h)) return showBaked();
  showArchive(h); // список выпусков не загрузился — всё равно пробуем по дате
}

// Список выпусков: digests/issues.json со своего домена (собирает build_feed.py);
// запасные пути — digests/index.json (старый формат) и GitHub API (лимит 60/час на IP).
async function listIssues() {
  const clean = a => a.filter(d => DATE_RE.test(d)).sort().reverse();
  try {
    const r = await fetchT(ROOT + "digests/issues.json", { cache: "no-cache" });
    if (!r.ok) throw new Error();
    const j = await r.json();
    if (!Array.isArray(j.dates) || !j.dates.length) throw new Error();
    return { dates: clean(j.dates), pages: Array.isArray(j.pages) ? j.pages : [] };
  } catch {}
  try {
    const r = await fetchT(ROOT + "digests/index.json", { cache: "no-cache" });
    if (!r.ok) throw new Error();
    const a = await r.json();
    if (!Array.isArray(a) || !a.length) throw new Error();
    return { dates: clean(a), pages: [] };
  } catch {}
  try {
    const r = await fetchT(`https://api.github.com/repos/${REPO}/contents/digests?ref=${BRANCH}`);
    if (!r.ok) throw new Error();
    const files = await r.json();
    const a = clean(files.map(f => f.name).filter(n => /\.md$/.test(n)).map(n => n.slice(0, -3)));
    if (!a.length) throw new Error();
    return { dates: a, pages: [] };
  } catch {}
  return null;
}

// --- Запуск: текст уже на экране ---
if (DOC.classList.contains("arch")) {
  // главная открыта с #датой архивного выпуска: запечённый текст спрятан, ждём список выпусков
  statusEl.textContent = "Загружаю " + location.hash.slice(1) + "…";
} else {
  current = PAGE_DATE; baked = true;
  setupImages(current);
  attachVotes(current);  // кнопки оценок вставляются сразу — до восстановления места, номера блоков с ними
  restorePos();
  ready = true;
  if (document.fonts) document.fonts.ready.then(() => { if (!touched && baked) restorePos(); });
}

document.getElementById("year").textContent = new Date().getFullYear();
document.getElementById("topBtn").onclick = () =>
  document.getElementById("issues").scrollIntoView({ behavior: "smooth", block: "start" });
const about = document.getElementById("about");
document.getElementById("aboutBtn").onclick = () => about.showModal();
about.querySelector(".close").onclick = () => about.close();
about.onclick = e => { if (e.target === about) about.close(); };

// Клик по логотипу на главной — к последнему выпуску без перезагрузки; на странице даты — обычная ссылка
if (IS_HOME) {
  document.getElementById("home").onclick = e => {
    e.preventDefault();
    showBaked();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
}

// Затем, не блокируя текст, — список выпусков для переключателя
(async () => {
  const list = await listIssues();
  if (list) { dates = list.dates; pages = list.pages; }
  if (IS_HOME) {
    window.addEventListener("hashchange", routeHash);
    if (DOC.classList.contains("arch")) routeHash();
  }
  placeOffset();
  renderNav();
})();
