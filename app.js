const SHEET_ID = "1C8h-LC1wu15TvjiXlVnTc0MzqkTEhy5zLv4ZUwNoBOg";
const SHEET_GID = "1657694311";
const SHEET_CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=${SHEET_GID}`;
// Pegá aquí la URL de tu Aplicación Web de Apps Script para proteger cédulas:
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyqPEaqUNv3rqdJ2q3kHVG6a8F7Vqt46Ml48GwZIgEARU5ZUTdw8mPUjzjfGfNfb73v/exec";

const DEFAULT_CENTER = [10.1856, -84.3917];

let allBusinesses = [];
let favorites = new Set(JSON.parse(localStorage.getItem("sheetmap_favs") || "[]"));
let userLocation = null;
let showMap = false;
let map = null;
let markersLayer = null;
let userLayer = null;

const state = {
  search: "",
  category: "",
  district: "",
  onlyOpen: false,
  onlyNearby: false,
  onlyFavs: false
};

document.addEventListener("DOMContentLoaded", () => {
  registerSW();
  setupIOSBanner();
  bindEvents();
  loadData();
});

function registerSW() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  }
}

function setupIOSBanner() {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  const dismissed = localStorage.getItem("ios_banner_dismissed");
  if (isIOS && !isStandalone && !dismissed) {
    document.getElementById("ios-install-banner").classList.remove("hidden");
  }
  document.getElementById("close-ios-banner").addEventListener("click", () => {
    document.getElementById("ios-install-banner").classList.add("hidden");
    localStorage.setItem("ios_banner_dismissed", "1");
  });
}

function bindEvents() {
  const searchInput = document.getElementById("search-input");
  searchInput.addEventListener("input", () => {
    state.search = searchInput.value.trim().toLowerCase();
    render();
  });

  const catSel = document.getElementById("filter-category");
  const onCatChange = () => { state.category = catSel.value; render(); };
  catSel.addEventListener("change", onCatChange);
  catSel.addEventListener("input", onCatChange);

  const distSel = document.getElementById("filter-district");
  const onDistChange = () => { state.district = distSel.value; render(); };
  distSel.addEventListener("change", onDistChange);
  distSel.addEventListener("input", onDistChange);

  document.getElementById("chip-open").addEventListener("click", (e) => {
    state.onlyOpen = !state.onlyOpen;
    e.currentTarget.classList.toggle("active", state.onlyOpen);
    render();
  });

  document.getElementById("chip-favs").addEventListener("click", (e) => {
    state.onlyFavs = !state.onlyFavs;
    e.currentTarget.classList.toggle("active", state.onlyFavs);
    render();
  });

  document.getElementById("chip-nearby").addEventListener("click", (e) => {
    if (!state.onlyNearby) {
      requestUserLocation(e.currentTarget);
    } else {
      state.onlyNearby = false;
      e.currentTarget.classList.remove("active");
      render();
    }
  });

  document.getElementById("chip-clear").addEventListener("click", resetAllFilters);

  document.getElementById("btn-toggle-view").addEventListener("click", () => {
    showMap = !showMap;
    document.getElementById("list-view").classList.toggle("hidden", showMap);
    document.getElementById("map-view").classList.toggle("hidden", !showMap);
    document.getElementById("btn-toggle-view").innerHTML = showMap ? "&#128203; Lista" : "&#128506;&#65039; Mapa";
    if (showMap) {
      initMap();
      setTimeout(() => { map.invalidateSize(); renderMap(); }, 120);
    }
  });

  document.getElementById("btn-refresh").addEventListener("click", () => loadData(true));

  // Soporte de botón "Atrás" y tecla Esc para cerrar la Ficha Completa
  window.addEventListener("popstate", () => {
    const id = new URLSearchParams(window.location.search).get("comercio");
    if (id) openDetail(id, false);
    else document.getElementById("detail-modal").classList.add("hidden");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDetail();
  });
}

function resetAllFilters() {
  state.search = "";
  state.category = "";
  state.district = "";
  state.onlyOpen = false;
  state.onlyNearby = false;
  state.onlyFavs = false;

  document.getElementById("search-input").value = "";
  document.getElementById("filter-category").value = "";
  document.getElementById("filter-district").value = "";
  document.getElementById("chip-open").classList.remove("active");
  document.getElementById("chip-nearby").classList.remove("active");
  document.getElementById("chip-favs").classList.remove("active");
  render();
}

async function loadData(force = false) {
  const statusEl = document.getElementById("status-count");
  statusEl.textContent = "Actualizando catálogo...";
  try {
    if (APPS_SCRIPT_URL) {
      const url = force ? `${APPS_SCRIPT_URL}?t=${Date.now()}` : APPS_SCRIPT_URL;
      const res = await fetch(url);
      if (!res.ok) throw new Error("Error en Apps Script");
      const json = await res.json();
      allBusinesses = json.map((item, idx) => buildBusiness({
        idx: item.rowIndex || (idx + 1),
        name: item.name,
        category: item.category,
        description: item.description,
        schedule: item.schedule,
        phone: item.phone,
        address: item.address,
        mapsUrl: item.mapsUrl,
        coords: item.lat && item.lng ? [item.lat, item.lng] : null,
        social: item.social,
        logo: item.logo,
        district: item.district
      }));
    } else {
      const url = force ? `${SHEET_CSV_URL}&t=${Date.now()}` : SHEET_CSV_URL;
      const res = await fetch(url);
      if (!res.ok) throw new Error("No se pudo leer el Google Sheet");
      const csvText = await res.text();
      const rows = parseCSV(csvText);
      allBusinesses = transformRows(rows);
    }
    populateSelects();
    render();
    checkDeepLink();
  } catch (err) {
    console.error(err);
    statusEl.textContent = "Error cargando datos (verificá conexión o URL)";
  }
}

function checkDeepLink() {
  const id = new URLSearchParams(window.location.search).get("comercio");
  if (id && allBusinesses.some((b) => b.id === id)) {
    openDetail(id, false);
  }
}

function buildBusiness({ idx, name, category, description, schedule, phone, address, mapsUrl, coords, social, logo, district }) {
  const cleanName = (name || "").trim();
  const slug = cleanName.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-");
  const phones = extractCRPhones(phone || "");
  const cleanMaps = (mapsUrl || "").trim();
  const parsedSocial = parseSocials((social || "").trim());

  return {
    id: `${slug}-${idx}`,
    name: cleanName,
    category: normalizeCategory((category || "Otros").trim()),
    description: (description || "").trim(),
    schedule: (schedule || "").trim(),
    rawPhone: (phone || "").trim(),
    whatsapp: phones.whatsapp,
    callPhone: phones.call,
    address: (address || "").trim(),
    mapsUrl: cleanMaps,
    coords: coords || extractCoordsFromUrl(cleanMaps),
    socials: parsedSocial.links,
    socialText: parsedSocial.rawHandle,
    logoThumb: convertDriveImage((logo || "").trim(), 250),
    logoFull: convertDriveImage((logo || "").trim(), 800),
    district: (district || "Sin distrito").trim()
  };
}

function parseCSV(text) {
  const rows = [];
  let row = [], val = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i], next = text[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') { val += '"'; i++; }
      else if (char === '"') inQuotes = false;
      else val += char;
    } else {
      if (char === '"') inQuotes = true;
      else if (char === ",") { row.push(val); val = ""; }
      else if (char === "\r" && next === "\n") { row.push(val); rows.push(row); row = []; val = ""; i++; }
      else if (char === "\n" || char === "\r") { row.push(val); rows.push(row); row = []; val = ""; }
      else val += char;
    }
  }
  if (val.length > 0 || row.length > 0) { row.push(val); rows.push(row); }
  return rows;
}

function transformRows(rows) {
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const latIdx = headers.findIndex((h) => h === "latitud" || h === "lat");
  const lngIdx = headers.findIndex((h) => h === "longitud" || h === "lng" || h === "lon");
  const estadoIdx = headers.findIndex((h) => h === "estado");

  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length < 13) continue;

    const name = (r[3] || "").trim();
    const consent = (r[12] || "").trim().toLowerCase();
    const estado = estadoIdx !== -1 ? (r[estadoIdx] || "").trim().toLowerCase() : "";
    if (!name || name === "asdf" || consent !== "acepto" || estado === "oculto") continue;

    let coords = null;
    if (latIdx !== -1 && lngIdx !== -1 && r[latIdx] && r[lngIdx]) {
      const lat = parseFloat(String(r[latIdx]).replace(",", "."));
      const lng = parseFloat(String(r[lngIdx]).replace(",", "."));
      if (!isNaN(lat) && !isNaN(lng)) coords = [lat, lng];
    }

    items.push(buildBusiness({
      idx: i,
      name,
      category: r[4],
      description: r[5],
      schedule: r[6],
      phone: r[7],
      address: r[8],
      mapsUrl: r[9],
      coords,
      social: r[10],
      logo: r[11],
      district: r[13]
    }));
  }
  return items;
}

function normalizeCategory(cat) {
  const low = cat.toLowerCase();
  if (low.startsWith("gastronom")) return "Gastronomía";
  if (low.includes("carnicer")) return "Carnicerías";
  if (low.includes("panaderia") || low.includes("reposter")) return "Panadería y Repostería";
  if (low.includes("lácteos") || low.includes("lacteos")) return "Productos Lácteos";
  return cat;
}

function extractCoordsFromUrl(url) {
  if (!url) return null;
  const match = url.match(/!3d([-+]?\d+\.\d+)!4d([-+]?\d+\.\d+)/) ||
                url.match(/[?&](?:q|query)=([-+]?\d+\.\d+)(?:,|%2C)([-+]?\d+\.\d+)/i) ||
                url.match(/@([-+]?\d+\.\d+),([-+]?\d+\.\d+)/);
  if (match) return [parseFloat(match[1]), parseFloat(match[2])];
  return null;
}

function convertDriveImage(url, size = 400) {
  if (!url || !url.startsWith("http")) return "";
  const match = url.match(/[?&]id=([a-zA-Z0-9_-]+)/) || url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match) return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w${size}`;
  return url;
}

window.imgFallback = function (imgEl, isHero = false) {
  if (isHero) { imgEl.style.display = "none"; return; }
  const ph = document.createElement("div");
  ph.className = "card-logo";
  ph.style.cssText = "display:flex;align-items:center;justify-content:center;font-size:1.5rem;";
  ph.innerHTML = "&#127978;";
  imgEl.replaceWith(ph);
};

function extractCRPhones(text) {
  const clean = text.replace(/[-\s()]/g, "");
  const matches = clean.match(/\d{8}/g) || [];
  const whatsapp = matches.find((n) => /^[5678]/.test(n)) || null;
  const call = matches[0] || null;
  return { whatsapp, call };
}

function parseSocials(text) {
  if (!text) return { links: [], rawHandle: "" };
  const lower = text.toLowerCase();
  if (lower.includes("no contamos") || lower === "no tiene" || lower === "no") {
    return { links: [], rawHandle: "" };
  }

  const rawUrls = text.match(/(?:https?:\/\/|www\.)[^\s,;]+/gi) || [];
  const links = [], seen = new Set();

  rawUrls.forEach((u) => {
    const clean = u.replace(/[.,;]+$/, "");
    const full = clean.startsWith("http") ? clean : `https://${clean}`;
    if (seen.has(full)) return;
    seen.add(full);

    const low = full.toLowerCase();
    let label = "Web", cls = "", icon = "&#127760;";
    if (low.includes("instagram.com")) { label = "Instagram"; cls = "btn-ig"; icon = "&#128248;"; }
    else if (low.includes("facebook.com") || low.includes("fb.com")) { label = "Facebook"; cls = "btn-fb"; icon = "&#128216;"; }
    else if (low.includes("tiktok.com")) { label = "TikTok"; cls = "btn-tt"; icon = "&#127925;"; }
    else if (low.includes("linktr.ee")) { label = "Enlaces"; cls = ""; icon = "&#128279;"; }

    links.push({ url: full, label, cls, icon });
  });

  return { links, rawHandle: links.length === 0 ? text.trim() : "" };
}

function isOpenNow(scheduleText) {
  if (!scheduleText) return null;
  const s = scheduleText.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (s.includes("siempre") || s.includes("todo el dia") || s.includes("24")) return true;

  const nowCR = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Costa_Rica" }));
  const day = nowCR.getDay();
  const currentMins = nowCR.getHours() * 60 + nowCR.getMinutes();

  const dayNames = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
  const todayName = dayNames[day];

  if (s.includes(`${todayName} cerrado`)) return false;
  if (day === 1 && s.includes("martes a domingo")) return false;
  if ((day === 1 || day === 2) && s.includes("miercoles") && !s.includes("lunes") && !s.includes("martes")) return false;
  if (day === 0 && !s.includes("domingo") && (s.includes("lunes a sabado") || s.includes("lunes a viernes") || s.includes("l-v") || s.includes("l a v"))) return false;
  if (day === 6 && !s.includes("sabado") && !s.includes("s y d") && (s.includes("lunes a viernes") || s.includes("l-v"))) return false;

  const regex = /(\d{1,2})(?::\s*(\d{2})?)?\s*(am|pm|a\.m\.?|p\.m\.?|md)?\s*(?:a|al|-|–|\/|\s+)\s*(\d{1,2})(?::\s*(\d{2})?)?\s*(am|pm|a\.m\.?|p\.m\.?|md)?/g;
  const matches = [...s.matchAll(regex)].filter((m) => m[3] || m[6] || m[2] || m[5]);
  if (matches.length === 0) return null;

  for (const m of matches) {
    const startMins = toMinutes(m[1], m[2], m[3] || "am");
    let endMins = toMinutes(m[4], m[5], m[6] || "pm");
    if (endMins <= startMins && endMins < 720) endMins += 720;
    if (currentMins >= startMins && currentMins <= endMins) return true;
  }
  return false;
}

function toMinutes(hStr, mStr, meridiem) {
  let h = parseInt(hStr, 10);
  const m = parseInt(mStr || "0", 10);
  if (meridiem && (meridiem.startsWith("p") || meridiem === "md") && h < 12) h += 12;
  if (meridiem && meridiem.startsWith("a") && h === 12) h = 0;
  return h * 60 + m;
}

function requestUserLocation(btn) {
  if (!navigator.geolocation) {
    alert("Tu dispositivo no soporta geolocalización.");
    return;
  }
  btn.innerHTML = "&#128205; Ubicando...";

  const onSuccess = (pos) => {
    userLocation = [pos.coords.latitude, pos.coords.longitude];
    state.onlyNearby = true;
    btn.innerHTML = "&#128205; Cerca de mí";
    btn.classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
  };

  navigator.geolocation.getCurrentPosition(
    onSuccess,
    () => {
      navigator.geolocation.getCurrentPosition(
        onSuccess,
        () => {
          btn.innerHTML = "&#128205; Cerca de mí";
          alert("No pudimos obtener tu ubicación. En iPhone revisá: Ajustes > Privacidad y seguridad > Localización > Sitios web de Safari.");
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
      );
    },
    { enableHighAccuracy: true, timeout: 7000, maximumAge: 30000 }
  );
}

function haversineKm(c1, c2) {
  const R = 6371;
  const dLat = ((c2[0] - c1[0]) * Math.PI) / 180;
  const dLon = ((c2[1] - c1[1]) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((c1[0] * Math.PI) / 180) * Math.cos((c2[0] * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDist(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

function populateSelects() {
  const cats = [...new Set(allBusinesses.map((b) => b.category))].sort();
  const dists = [...new Set(allBusinesses.map((b) => b.district))].sort();

  const catSel = document.getElementById("filter-category");
  catSel.innerHTML = `<option value="">Todas las categorías (${cats.length})</option>` +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  catSel.value = cats.includes(state.category) ? state.category : "";
  state.category = catSel.value;

  const distSel = document.getElementById("filter-district");
  distSel.innerHTML = `<option value="">Todos los distritos (${dists.length})</option>` +
    dists.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
  distSel.value = dists.includes(state.district) ? state.district : "";
  state.district = distSel.value;
}

function getFilteredBusinesses() {
  state.category = document.getElementById("filter-category").value;
  state.district = document.getElementById("filter-district").value;
  state.search = document.getElementById("search-input").value.trim().toLowerCase();

  let list = allBusinesses.map((b) => {
    const openStatus = isOpenNow(b.schedule);
    const distanceKm = userLocation && b.coords ? haversineKm(userLocation, b.coords) : null;
    return { ...b, openStatus, distanceKm };
  });

  list = list.filter((b) => {
    if (state.category && b.category !== state.category) return false;
    if (state.district && b.district !== state.district) return false;
    if (state.onlyOpen && b.openStatus !== true) return false;
    if (state.onlyFavs && !favorites.has(b.id)) return false;
    if (state.search) {
      const hay = `${b.name} ${b.description} ${b.category} ${b.district} ${b.address}`.toLowerCase();
      if (!hay.includes(state.search)) return false;
    }
    return true;
  });

  if (state.onlyNearby && userLocation) {
    list.sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999));
  }
  return list;
}

function render() {
  const filtered = getFilteredBusinesses();
  document.getElementById("status-count").textContent = `${filtered.length} comercios encontrados`;
  document.getElementById("fav-count").textContent = favorites.size;

  const hasFilters = Boolean(state.search || state.category || state.district || state.onlyOpen || state.onlyNearby || state.onlyFavs);
  document.getElementById("chip-clear").classList.toggle("hidden", !hasFilters);

  const container = document.getElementById("list-view");
  if (filtered.length === 0) {
    container.innerHTML = `<div class="card"><p>No hay comercios que coincidan con los filtros seleccionados.</p></div>`;
  } else {
    container.innerHTML = filtered.map(renderCard).join("");
  }

  if (showMap) renderMap(filtered);
}

function renderCard(b) {
  const isFav = favorites.has(b.id);
  const waMsg = encodeURIComponent(`Hola ${b.name}, vi su comercio en la Guía Comercial de la Municipalidad de Zarcero y me gustaría hacer una consulta.`);
  const waHref = b.whatsapp ? `https://wa.me/506${b.whatsapp}?text=${waMsg}` : "";
  const openBadge = b.openStatus === true
    ? `<span class="badge open">&#128994; Abierto ahora</span>`
    : b.openStatus === false
      ? `<span class="badge closed">&#128308; Cerrado</span>`
      : `<span class="badge">&#128338; Ver horario</span>`;
  const distBadge = b.distanceKm !== null
    ? `<span class="badge dist">&#128205; a ${formatDist(b.distanceKm)}</span>`
    : "";

  const imgHtml = b.logoThumb
    ? `<img class="card-logo" src="${escapeHtml(b.logoThumb)}" alt="${escapeHtml(b.name)}" loading="lazy" onerror="imgFallback(this)" />`
    : `<div class="card-logo" style="display:flex;align-items:center;justify-content:center;font-size:1.5rem;">&#127978;</div>`;

  const socialButtons = b.socials
    .map((s) => `<a class="btn-action ${s.cls}" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${s.icon} ${s.label}</a>`)
    .join("");

  return `
    <article class="card">
      <div class="card-head" onclick="openDetail('${b.id}')" style="cursor:pointer">
        ${imgHtml}
        <div class="card-title-wrap">
          <div class="card-title">${escapeHtml(b.name)}</div>
          <div class="card-meta">${escapeHtml(b.category)} &bull; ${escapeHtml(b.district)}</div>
        </div>
        <button class="fav-btn" onclick="event.stopPropagation(); toggleFav('${b.id}')" aria-label="Favorito">
          ${isFav ? "&#10084;&#65039;" : "&#129293;"}
        </button>
      </div>

      <div class="badges">${openBadge}${distBadge}</div>
      ${b.description ? `<p class="card-desc">${escapeHtml(b.description)}</p>` : ""}
      ${b.address ? `<div class="card-info">&#128204; ${escapeHtml(b.address)}</div>` : ""}
      ${b.schedule ? `<div class="card-info">&#128338; ${escapeHtml(b.schedule)}</div>` : ""}
      ${b.socialText ? `<div class="card-info">&#128241; Red social: ${escapeHtml(b.socialText)}</div>` : ""}

      <div class="card-actions">
        ${waHref ? `<a class="btn-action btn-wa" href="${waHref}" target="_blank" rel="noopener">&#128172; WhatsApp</a>` : ""}
        ${b.callPhone ? `<a class="btn-action" href="tel:+506${b.callPhone}">&#128222; Llamar</a>` : ""}
        ${b.mapsUrl ? `<a class="btn-action btn-map" href="${escapeHtml(b.mapsUrl)}" target="_blank" rel="noopener">&#128506;&#65039; Maps</a>` : ""}
        ${socialButtons}
        <button class="btn-action" onclick="openDetail('${b.id}')">&#8505;&#65039; Ficha</button>
        <button class="btn-action" onclick="shareBusiness('${b.id}')">&#128279; Compartir</button>
      </div>
    </article>
  `;
}

window.openDetail = function (id, pushUrl = true) {
  const b = getFilteredBusinesses().find((x) => x.id === id) || allBusinesses.find((x) => x.id === id);
  if (!b) return;

  if (pushUrl) {
    history.pushState({ detailId: id }, "", `?comercio=${encodeURIComponent(id)}`);
  }

  const isFav = favorites.has(b.id);
  const waMsg = encodeURIComponent(`Hola ${b.name}, vi su comercio en la Guía Comercial de la Municipalidad de Zarcero y me gustaría hacer una consulta.`);
  const waHref = b.whatsapp ? `https://wa.me/506${b.whatsapp}?text=${waMsg}` : "";
  const socialButtons = b.socials
    .map((s) => `<a class="btn-action ${s.cls}" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${s.icon} ${s.label}</a>`)
    .join("");

  document.getElementById("modal-body").innerHTML = `
    ${b.logoFull ? `<img class="modal-hero" src="${escapeHtml(b.logoFull)}" alt="${escapeHtml(b.name)}" onerror="imgFallback(this, true)" />` : ""}
    <h2 style="font-size:1.25rem;margin-bottom:4px;">${escapeHtml(b.name)}</h2>
    <div style="color:#6b7280;font-size:0.88rem;margin-bottom:10px;">
      ${escapeHtml(b.category)} &bull; ${escapeHtml(b.district)}
      ${b.distanceKm != null ? ` &bull; a ${formatDist(b.distanceKm)}` : ""}
    </div>

    ${b.description ? `<div class="modal-section"><strong>Descripción:</strong><br>${escapeHtml(b.description)}</div>` : ""}
    ${b.schedule ? `<div class="modal-section"><strong>Horario:</strong><br>${escapeHtml(b.schedule)}</div>` : ""}
    ${b.address ? `<div class="modal-section"><strong>Dirección exacta:</strong><br>${escapeHtml(b.address)}</div>` : ""}
    ${b.rawPhone ? `<div class="modal-section"><strong>Teléfono / WhatsApp:</strong><br>${escapeHtml(b.rawPhone)}</div>` : ""}
    ${b.socialText ? `<div class="modal-section"><strong>Red social:</strong><br>${escapeHtml(b.socialText)}</div>` : ""}

    <div class="card-actions" style="margin-top:16px;">
      ${waHref ? `<a class="btn-action btn-wa" href="${waHref}" target="_blank" rel="noopener">&#128172; WhatsApp</a>` : ""}
      ${b.callPhone ? `<a class="btn-action" href="tel:+506${b.callPhone}">&#128222; Llamar</a>` : ""}
      ${b.mapsUrl ? `<a class="btn-action btn-map" href="${escapeHtml(b.mapsUrl)}" target="_blank" rel="noopener">&#128506;&#65039; Ir a Maps</a>` : ""}
      ${socialButtons}
      <button class="btn-action" onclick="toggleFav('${b.id}'); openDetail('${b.id}', false)">${isFav ? "&#10084;&#65039; Guardado" : "&#129293; Favorito"}</button>
      <button class="btn-action" onclick="shareBusiness('${b.id}')">&#128279; Compartir</button>
    </div>
  `;

  document.getElementById("detail-modal").classList.remove("hidden");
};

window.closeDetail = function () {
  const modal = document.getElementById("detail-modal");
  if (modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");

  if (history.state && history.state.detailId) {
    history.back();
  } else if (window.location.search.includes("comercio=")) {
    history.replaceState(null, "", window.location.pathname);
  }
};

window.toggleFav = function (id) {
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  localStorage.setItem("sheetmap_favs", JSON.stringify([...favorites]));
  render();
};

window.shareBusiness = async function (id) {
  const b = allBusinesses.find((x) => x.id === id);
  if (!b) return;
  const shareUrl = `${window.location.origin}${window.location.pathname}?comercio=${encodeURIComponent(b.id)}`;
  const text = `${b.name} (${b.district}) - Guía Comercial de la Municipalidad de Zarcero\n${b.address}`;
  if (navigator.share) {
    try { await navigator.share({ title: b.name, text, url: shareUrl }); } catch {}
  } else if (navigator.clipboard) {
    await navigator.clipboard.writeText(`${text}\n${shareUrl}`);
    alert("Enlace directo copiado al portapapeles");
  }
};

function initMap() {
  if (map) return;
  map = L.map("map").setView(DEFAULT_CENTER, 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap"
  }).addTo(map);

  userLayer = L.layerGroup().addTo(map);
  markersLayer = typeof L.markerClusterGroup === "function"
    ? L.markerClusterGroup({ spiderfyOnMaxZoom: true, showCoverageOnHover: false, maxClusterRadius: 42 }).addTo(map)
    : L.layerGroup().addTo(map);
}

function renderMap(list = getFilteredBusinesses()) {
  if (!map || !markersLayer || !userLayer) return;
  userLayer.clearLayers();
  markersLayer.clearLayers();

  if (userLocation) {
    L.circle(userLocation, { radius: 2000, color: "#0284c7", fillOpacity: 0.08, weight: 1 }).addTo(userLayer);
    L.circleMarker(userLocation, { radius: 8, color: "#0284c7", fillColor: "#38bdf8", fillOpacity: 1 })
      .bindPopup("&#128205; Estás aquí")
      .addTo(userLayer);
  }

  const bounds = [];
  list.forEach((b) => {
    if (!b.coords) return;
    bounds.push(b.coords);

    const waLink = b.whatsapp ? `<a href="https://wa.me/506${b.whatsapp}" target="_blank">WhatsApp</a>` : "";
    const gMaps = b.mapsUrl ? `<a href="${escapeHtml(b.mapsUrl)}" target="_blank">Maps</a>` : "";
    const socialsHtml = b.socials.map((s) => `<a href="${escapeHtml(s.url)}" target="_blank">${s.label}</a>`).join(" &bull; ");
    const linksRow = [waLink, gMaps, socialsHtml].filter(Boolean).join(" &bull; ");

    const popupHtml = `
      <div style="min-width:200px;font-size:0.85rem;line-height:1.35;">
        <strong>${escapeHtml(b.name)}</strong><br>
        <span style="color:#6b7280;">${escapeHtml(b.category)} &bull; ${escapeHtml(b.district)}</span>
        ${b.distanceKm != null ? `<br><span style="color:#0284c7;font-weight:600;">A ${formatDist(b.distanceKm)}</span>` : ""}
        ${b.schedule ? `<br>&#128338; ${escapeHtml(b.schedule)}` : ""}
        ${b.address ? `<br>&#128204; ${escapeHtml(b.address)}` : ""}
        ${linksRow ? `<div style="margin-top:6px;">${linksRow}</div>` : ""}
        <button onclick="openDetail('${b.id}')" style="margin-top:8px;width:100%;padding:6px;border:none;border-radius:6px;background:#007a33;color:#fff;font-weight:600;cursor:pointer;">
          Ver ficha completa
        </button>
      </div>
    `;

    markersLayer.addLayer(L.marker(b.coords).bindPopup(popupHtml));
  });

  const infoEl = document.getElementById("map-info");
  if (list.length > bounds.length) {
    infoEl.textContent = `Mostrando ${bounds.length} de ${list.length} con GPS`;
    infoEl.classList.remove("hidden");
  } else {
    infoEl.classList.add("hidden");
  }

  if (state.onlyNearby && userLocation) {
    map.setView(userLocation, 14);
  } else if (bounds.length > 0) {
    map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
