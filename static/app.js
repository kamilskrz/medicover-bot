// Okno wyboru wyszukiwań. Czysty JS, bez bibliotek.
// Formularz (kaskada: Miasto -> Specjalizacja -> Placówki -> Lekarze, plus zakres dat) dodaje
// wyszukiwania do listy; Start sprawdza całą listę, a terminy pokazujemy osobno dla każdego.
// Stan bota czytamy z /api/state co ~2 s; listy opcji z /api/options (zob. app.py).
"use strict";

const POLL_MS = 2000;
const REGIONS_RETRY_MS = 15000;

const STATUS_TEXT = {
  connecting: "Łączenie z Medicover…",
  ready: "Gotowy",
  checking: "Sprawdzam…",
  login_required: "Wymagane logowanie",
  manual_login: "Czekam na zalogowanie w przeglądarce…",
};

const $ = (id) => document.getElementById(id);

// --- komunikacja z serwerem ---

async function api(path, options) {
  const resp = await fetch(path, options);
  let data = null;
  try {
    data = await resp.json();
  } catch (e) {
    // odpowiedź bez JSON-a, np. serwer zamknięty
  }
  if (!resp.ok) throw new Error((data && data.error) || `Błąd serwera (${resp.status})`);
  return data;
}

function fetchOptions(regionId, specialtyId, clinicIds) {
  const params = new URLSearchParams();
  if (regionId) params.append("region_id", regionId);
  if (specialtyId) params.append("specialty_id", specialtyId);
  for (const id of clinicIds || []) params.append("clinic_id", id);
  return api("/api/options?" + params.toString());
}

function post(path, body) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
}

// --- lista z filtrem tekstowym (jedna albo wiele pozycji) ---

function normalize(text) {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l");
}

class Picker {
  constructor(id, multi, onChange) {
    this.el = $(id);
    this.multi = multi;
    this.onChange = onChange;
    this.items = [];
    this.selected = new Map(); // id -> {id, name}
    this.message = "";
    this.filter = this.el.querySelector(".filter");
    this.list = this.el.querySelector(".list");
    this.summary = this.el.querySelector(".summary");
    this.filter.addEventListener("input", () => this.render());
    this.list.addEventListener("change", (e) => this.toggle(e.target));
  }

  setItems(items, message) {
    this.items = items || [];
    this.message = message || "";
    this.render();
  }

  setSelected(options) {
    this.selected = new Map((options || []).map((o) => [o.id, o]));
    this.render();
  }

  values() {
    return [...this.selected.values()];
  }

  value() {
    return this.values()[0] || null;
  }

  toggle(input) {
    const item = this.items.find((o) => o.id === input.value);
    if (!item) return;
    if (!this.multi) this.selected = new Map([[item.id, item]]);
    else if (input.checked) this.selected.set(item.id, item);
    else this.selected.delete(item.id);
    this.renderSummary();
    this.onChange();
  }

  render() {
    const query = normalize(this.filter.value.trim());
    const shown = query ? this.items.filter((o) => normalize(o.name).includes(query)) : this.items;
    this.list.replaceChildren();
    if (!shown.length) {
      const p = document.createElement("div");
      p.className = "empty";
      p.textContent = this.message || (this.items.length ? "Brak pasujących pozycji" : "Brak pozycji");
      this.list.append(p);
    }
    for (const o of shown) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = this.multi ? "checkbox" : "radio";
      input.name = this.el.id;
      input.value = o.id;
      input.checked = this.selected.has(o.id);
      const span = document.createElement("span");
      span.textContent = o.name;
      label.append(input, span);
      this.list.append(label);
    }
    this.renderSummary();
  }

  renderSummary() {
    const names = this.values().map((o) => o.name);
    this.summary.textContent = names.length ? "Wybrano: " + names.join(", ") : "";
  }
}

// --- formularz i kaskada ---

const region = new Picker("pick-region", false, onRegionChange);
const specialty = new Picker("pick-specialty", false, onSpecialtyChange);
const clinics = new Picker("pick-clinics", true, onClinicsChange);
const doctors = new Picker("pick-doctors", true, updateButtons);

let formSeq = 0; // każda zmiana kaskady unieważnia odpowiedzi na wcześniejsze zapytania
let loadingSeq = null; // formSeq, przy którym applySearch jeszcze wypełnia formularz
let status = null;
let list = []; // wyszukiwania do sprawdzania (w formacie API)
let running = false; // bot sprawdza listę: nie można jej zmieniać
let editing = null; // pozycja listy poprawiana w formularzu
let regionsLoaded = false;
let regionsTried = 0;
let regionsLoading = false;
let savedChecked = false;

function showMessages(id, lines) {
  const box = $(id);
  box.replaceChildren(...lines.map((line) => Object.assign(document.createElement("p"), { textContent: line })));
  box.hidden = !lines.length;
}

const showError = (text) => showMessages("error", text ? [text] : []);
const showWarnings = (lines) => showMessages("warnings", lines || []);

// Pozycje z `available` (z aktualnymi nazwami), które były w `selected`.
const keep = (selected, available) => available.filter((a) => selected.some((o) => o.id === a.id));
const missing = (selected, kept) => selected.filter((o) => !kept.some((k) => k.id === o.id));

function resetBelowRegion() {
  specialty.setSelected([]);
  specialty.setItems([], "Najpierw wybierz miasto");
  resetBelowSpecialty();
}

function resetBelowSpecialty() {
  clinics.setSelected([]);
  clinics.setItems([], "Najpierw wybierz specjalizację");
  doctors.setSelected([]);
  doctors.setItems([], "Najpierw wybierz specjalizację");
}

async function onRegionChange() {
  const seq = ++formSeq;
  resetBelowRegion();
  specialty.setItems([], "Ładowanie…");
  showError("");
  updateButtons();
  try {
    const o = await fetchOptions(region.value().id);
    if (seq !== formSeq) return;
    specialty.setItems(o.specialties, "Brak specjalizacji w tym mieście");
  } catch (e) {
    if (seq !== formSeq) return;
    specialty.setItems([], "Nie udało się pobrać listy");
    showError(e.message);
  }
}

async function onSpecialtyChange() {
  const seq = ++formSeq;
  resetBelowSpecialty();
  clinics.setItems([], "Ładowanie…");
  doctors.setItems([], "Ładowanie…");
  showError("");
  updateButtons();
  try {
    const o = await fetchOptions(region.value().id, specialty.value().id);
    if (seq !== formSeq) return;
    clinics.setItems(o.clinics, "Brak placówek");
    doctors.setItems(o.doctors, "Brak lekarzy");
  } catch (e) {
    if (seq !== formSeq) return;
    clinics.setItems([], "Nie udało się pobrać listy");
    doctors.setItems([], "Nie udało się pobrać listy");
    showError(e.message);
  }
}

async function onClinicsChange() {
  // Wybrane placówki zawężają listę lekarzy; lekarze spoza niej wypadają z wyboru.
  const seq = ++formSeq;
  doctors.setItems(doctors.items, "Ładowanie…");
  showError("");
  updateButtons();
  try {
    const o = await fetchOptions(region.value().id, specialty.value().id, clinics.values().map((c) => c.id));
    if (seq !== formSeq) return;
    const before = doctors.values();
    const kept = keep(before, o.doctors);
    doctors.setItems(o.doctors, "Brak lekarzy w wybranych placówkach");
    doctors.setSelected(kept);
    showWarnings(
      missing(before, kept).map((d) => `Lekarz ${d.name} nie przyjmuje w wybranych placówkach – usunięto z wyboru`)
    );
    updateButtons();
  } catch (e) {
    if (seq !== formSeq) return;
    showError(e.message);
  }
}

async function loadRegions() {
  regionsTried = Date.now();
  regionsLoading = true;
  const seq = formSeq;
  try {
    const o = await fetchOptions();
    if (seq !== formSeq) return;
    region.setItems(o.regions, "Brak miast");
    regionsLoaded = true;
    showError("");
    if (!savedChecked) await loadSavedSearch();
  } catch (e) {
    if (seq !== formSeq) return;
    region.setItems([], "Nie udało się pobrać listy miast");
    showError(e.message);
  } finally {
    regionsLoading = false;
  }
}

// Zapamiętane wyszukiwania (last_search.json) przywrócone przez serwer względem aktualnych list,
// z ostrzeżeniami o pozycjach, które wypadły. Tylko wypełniają listę: Start naciska użytkownik.
// Trwające sprawdzanie i lista ułożona przez użytkownika mają pierwszeństwo.
async function loadSavedSearch() {
  savedChecked = true;
  let saved;
  try {
    saved = await api("/api/saved-search");
  } catch (e) {
    return; // brak zapamiętanych wyszukiwań nie jest błędem okna
  }
  if (running || list.length) return;
  list = saved.searches || [];
  showWarnings(saved.warnings);
  renderList();
}

// Ustawia formularz na wyszukiwanie (edycja pozycji listy): ładuje kolejne poziomy kaskady
// i zaznacza to, co nadal jest na listach.
async function applySearch(s) {
  const seq = ++formSeq;
  const warnings = [];
  showError("");
  // Do końca ładowania nie ma w formularzu poprzedniego wyboru i nie da się go zapisać.
  loadingSeq = seq;
  region.setSelected([]);
  resetBelowRegion();
  $("date-from").value = s.date_from || "";
  $("date-to").value = s.date_to || "";
  updateButtons();
  try {
    const top = await fetchOptions();
    if (seq !== formSeq) return;
    region.setItems(top.regions, "Brak miast");
    regionsLoaded = true;
    const r = top.regions.find((o) => o.id === s.region.id);
    region.setSelected(r ? [r] : []);
    resetBelowRegion();
    if (!r) {
      warnings.push(`Miasto ${s.region.name} nie jest już dostępne – usunięto z filtrów`);
      return;
    }

    const forRegion = await fetchOptions(r.id);
    if (seq !== formSeq) return;
    specialty.setItems(forRegion.specialties, "Brak specjalizacji w tym mieście");
    const sp = forRegion.specialties.find((o) => o.id === s.specialty.id);
    if (!sp) {
      warnings.push(`Specjalizacja ${s.specialty.name} nie jest już dostępna – usunięto z filtrów`);
      return;
    }
    specialty.setSelected([sp]);

    const forSpecialty = await fetchOptions(r.id, sp.id);
    if (seq !== formSeq) return;
    clinics.setItems(forSpecialty.clinics, "Brak placówek");
    const keptClinics = keep(s.clinics, forSpecialty.clinics);
    clinics.setSelected(keptClinics);
    let doctorOptions = forSpecialty.doctors;
    if (keptClinics.length) {
      doctorOptions = (await fetchOptions(r.id, sp.id, keptClinics.map((c) => c.id))).doctors;
      if (seq !== formSeq) return;
    }
    doctors.setItems(doctorOptions, "Brak lekarzy");
    const keptDoctors = keep(s.doctors, doctorOptions);
    doctors.setSelected(keptDoctors);

    for (const c of missing(s.clinics, keptClinics)) warnings.push(`Placówka ${c.name} nie jest już dostępna – usunięto z filtrów`);
    for (const d of missing(s.doctors, keptDoctors)) warnings.push(`Lekarz ${d.name} nie jest już dostępny – usunięto z filtrów`);
  } catch (e) {
    if (seq !== formSeq) return;
    regionsLoaded = false; // spróbujemy pobrać miasta ponownie przy kolejnym odpytaniu stanu
    showError(e.message);
  } finally {
    if (seq === formSeq) {
      loadingSeq = null;
      showWarnings(warnings);
      updateButtons();
    }
  }
}

// --- lista wyszukiwań ---

// Wyszukiwanie z formularza albo null, gdy brakuje miasta lub specjalizacji.
function formSearch() {
  if (!region.value() || !specialty.value()) return null;
  return {
    region: region.value(),
    specialty: specialty.value(),
    clinics: clinics.values(),
    doctors: doctors.values(),
    date_from: $("date-from").value || null,
    date_to: $("date-to").value || null,
  };
}

// Te same filtry bez względu na kolejność zaznaczania.
function searchKey(s) {
  const ids = (options) => options.map((o) => o.id).sort();
  return JSON.stringify([s.region.id, s.specialty.id, ids(s.clinics), ids(s.doctors), s.date_from, s.date_to]);
}

const searchTitle = (s) => `${s.specialty.name} – ${s.region.name}`;

function searchDetails(s) {
  const names = (options, any) => (options.length ? options.map((o) => o.name).join(", ") : any);
  let dates = "dowolny termin";
  if (s.date_from && s.date_to) dates = `${s.date_from} – ${s.date_to}`;
  else if (s.date_from) dates = `od ${s.date_from}`;
  else if (s.date_to) dates = `do ${s.date_to}`;
  return [names(s.clinics, "dowolna placówka"), names(s.doctors, "dowolny lekarz"), dates].join(" · ");
}

const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function renderList() {
  const items = list.map((s) => {
    const item = el("li", { className: s === editing ? "editing" : "" },
      el("div", { className: "info" },
        el("strong", { textContent: searchTitle(s) }),
        el("span", { className: "hint", textContent: searchDetails(s) })));
    if (!running) {
      item.append(
        el("button", { textContent: "Edytuj", onclick: () => editSearch(s) }),
        el("button", { textContent: "Usuń", onclick: () => removeSearch(s) }));
    }
    return item;
  });
  $("searches").replaceChildren(...items);
  $("form-panel").hidden = running;
  $("form-title").textContent = editing ? "Edycja wyszukiwania" : "Nowe wyszukiwanie";
  $("add").textContent = editing ? "Zapisz zmiany" : "Dodaj do listy";
  $("cancel-edit").hidden = !editing;
  updateButtons();
}

// Co zrobi Start: sprawdza listę, a przy pustej liście samo wyszukiwanie z formularza.
function toStart() {
  if (list.length) return list;
  const s = formSearch();
  return s ? [s] : [];
}

function updateButtons() {
  const current = formSearch();
  $("add").disabled = !current || loadingSeq === formSeq;
  $("start").disabled = running || !!editing || status !== "ready" || !toStart().length;
  $("stop").disabled = !running;

  let hint = "";
  if (!list.length) hint = "Lista jest pusta – Start sprawdzi wyszukiwanie z formularza.";
  else if (!running && editing) hint = "Zapisz albo anuluj edycję, żeby wystartować.";
  else if (!running && current && !list.some((s) => searchKey(s) === searchKey(current))) {
    hint = "Wybór w formularzu nie jest na liście – Start go pominie.";
  }
  $("list-hint").textContent = hint;
}

function checkDates(s) {
  if (s.date_from && s.date_to && s.date_from > s.date_to) {
    showError("Data „od” jest późniejsza niż data „do”.");
    return false;
  }
  return true;
}

function addSearch() {
  const s = formSearch();
  if (!s || !checkDates(s)) return;
  if (list.some((other) => other !== editing && searchKey(other) === searchKey(s))) {
    showError("To wyszukiwanie jest już na liście.");
    return;
  }
  if (editing) list = list.map((other) => (other === editing ? s : other));
  else list.push(s);
  editing = null;
  showError("");
  showWarnings([]);
  renderList();
}

function editSearch(s) {
  editing = s;
  renderList();
  $("form-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  applySearch(s);
}

function removeSearch(s) {
  list = list.filter((other) => other !== s);
  if (editing === s) editing = null;
  renderList();
}

$("add").addEventListener("click", addSearch);
$("cancel-edit").addEventListener("click", () => {
  editing = null;
  showError("");
  renderList();
});
$("date-from").addEventListener("input", updateButtons);
$("date-to").addEventListener("input", updateButtons);

$("start").addEventListener("click", async () => {
  const searches = toStart();
  if (!searches.every(checkDates)) return;
  $("start").disabled = true;
  try {
    await post("/api/start", { searches });
    list = searches;
    showError("");
    showWarnings([]);
  } catch (e) {
    showError(e.message);
  }
  refresh();
});

$("stop").addEventListener("click", async () => {
  $("stop").disabled = true;
  try {
    await post("/api/stop");
  } catch (e) {
    showError(e.message);
  }
  refresh();
});

// --- stan bota ---

function renderStatus(st) {
  let text = STATUS_TEXT[st.status] || st.status;
  if (st.status === "checking") {
    const last = st.searches.map((e) => e.last_check).filter(Boolean).sort().pop();
    text += last ? ` (ostatnie sprawdzenie: ${last.slice(11, 19)})` : " (pierwsze sprawdzenie w toku)";
  }
  if ((st.status === "login_required" || st.status === "manual_login") && st.searches.length) {
    text += " – sprawdzanie wstrzymane";
  }
  $("status-text").textContent = text;
  $("status-dot").className = "dot " + st.status;
  const needsLogin = st.status === "login_required";
  if (needsLogin && $("login-slot").hidden) $("manual-login").disabled = false;
  $("login-slot").hidden = !needsLogin;
}

$("manual-login").addEventListener("click", async () => {
  $("manual-login").disabled = true; // do następnego pokazania przycisku
  try {
    await post("/api/login");
    showError("");
  } catch (e) {
    showError(e.message);
    $("manual-login").disabled = false;
  }
  refresh();
});

function slotsTable(entry) {
  const head = el("tr", {}, ...["Data", "Godzina", "Lekarz", "Placówka"].map((t) => el("th", { textContent: t })));
  const rows = entry.slots.map((s) =>
    el("tr", {}, ...[s.date, s.time, s.doctor, s.clinic].map((value) => el("td", { textContent: value }))));
  if (!rows.length) {
    let text = "Brak terminów w zakresie";
    if (!entry.last_check) text = entry.error ? "Brak wyniku" : "Czekam na pierwsze sprawdzenie…";
    rows.push(el("tr", {}, el("td", { colSpan: 4, className: "empty", textContent: text })));
  }
  return el("table", {}, el("thead", {}, head), el("tbody", {}, ...rows));
}

function resultBlock(entry) {
  const meta = entry.last_check ? `terminy: ${entry.slots.length}, sprawdzono ${entry.last_check.slice(11, 19)}` : "";
  const block = el("article", {},
    el("h3", {}, searchTitle(entry.search), el("span", { className: "hint", textContent: meta })),
    el("div", { className: "hint", textContent: searchDetails(entry.search) }));
  if (entry.error) {
    block.append(el("div", { className: "error", textContent: `Ostatnie sprawdzenie nieudane: ${entry.error}` }));
  }
  block.append(slotsTable(entry));
  return block;
}

let shownResults = null; // przerysowujemy tylko po zmianie, żeby nie gubić zaznaczenia tekstu

function renderResults(st) {
  const json = JSON.stringify(st.searches);
  if (json === shownResults) return;
  shownResults = json;
  const blocks = st.searches.map(resultBlock);
  if (!blocks.length) blocks.push(el("p", { className: "hint", textContent: "Brak aktywnego wyszukiwania" }));
  $("results").replaceChildren(...blocks);
}

function renderLog(st) {
  const box = $("log");
  const text = st.log.join("\n");
  if (box.textContent === text) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.textContent = text;
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function render(st) {
  status = st.status;
  renderStatus(st);
  renderResults(st);
  renderLog(st);

  const active = st.searches.map((e) => e.search);
  if (active.length) {
    // Trwa sprawdzanie (także wstrzymane przez wymagane logowanie): listy nie można zmieniać.
    if (!running || JSON.stringify(list) !== JSON.stringify(active)) {
      running = true;
      editing = null;
      list = active;
      renderList();
    }
  } else if (running) {
    running = false; // po Stop lista zostaje do poprawienia
    renderList();
  }
  if (!regionsLoaded && !regionsLoading && (status === "ready" || status === "checking") && Date.now() - regionsTried > REGIONS_RETRY_MS) {
    loadRegions();
  }
  updateButtons();
}

let pollTimer = null;

async function refresh() {
  clearTimeout(pollTimer);
  try {
    render(await api("/api/state"));
  } catch (e) {
    $("status-text").textContent = "Brak połączenia z botem (czy python bot.py nadal działa?)";
    $("status-dot").className = "dot offline";
    status = null;
    updateButtons();
  }
  pollTimer = setTimeout(refresh, POLL_MS);
}

region.setItems([], "Czekam na połączenie z Medicover…");
resetBelowRegion();
renderList();
refresh();
