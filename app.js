const SHEET_ID = "1C8h-LC1wu15TvjiXlVnTc0MzqkTEhy5zLv4ZUwNoBOg";
const SHEET_GID = "1657694311";
const SHEET_CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=${SHEET_GID}`;
const APPS_SCRIPT_URL = "";

const DEFAULT_CENTER = [10.1856, -84.3917];

let allBusinesses = [];
let favorites = new Set(JSON.parse(localStorage.getItem("sheetmap_favs") || "[]"));
let userLocation = null;
let showMap = false;
let map = null;
let markersLayer = null;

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
  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value.trim().toLowerCase();
    render();
  });

  document.getElementById("filter-category").addEventListener("change", (e) => {
    state.category = e.target.value;
    render();
  });

  document.getElementById("filter-district").addEventListener("change", (e) => {
    state.district = e.target.value;
    render();
  });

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
      allBusinesses = json.map((item, idx) => {
        const phones = extractCRPhones(item.phone || "");
        return {
          id: `${item.name.toLowerCase().replace(/\s+/g, "-")}-${idx}`,
          name: item.name,
          category: normalizeCategory(item.category || "Otros"),
          description: item.description || "",
          schedule: item.schedule || "",
          rawPhone: item.phone || "",
          whatsapp: phones.whatsapp,
          callPhone: phones.call,
          address: item.address || "",
          mapsUrl: item.mapsUrl || "",
          coords: item.lat && item.lng ? [item.lat, item.lng] : extractCoordsFromUrl(item.mapsUrl || ""),
          socials: extractLinks(item.social || ""),
          logoUrl: convertDriveImage(item.logo || ""),
          district: item.district || "Sin distrito"
        };
      });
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
  } catch (err) {
    console.error(err);
    statusEl.textContent = "Error cargando datos (verificá permisos de lectura del Sheet)";
  }
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let val = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        val += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        val += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ",") {
        row.push(val);
        val = "";
      } else if (char === "\r" && next === "\n") {
        row.push(val);
        rows.push(row);
        row = [];
        val = "";
        i++;
      } else if (char === "\n" || char === "\r") {
        row.push(val);
        rows.push(row);
        row = [];
        val = "";
      } else {
        val += char;
      }
    }
  }
  if (val.length > 0 || row.length > 0) {
    row.push(val);
    rows.push(row);
  }
  return rows;
}

function transformRows(rows) {
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const latIdx = headers.findIndex((h) => h.includes("lat"));
  const lngIdx = headers.findIndex((h) => h.includes("lon") || h.includes("lng"));

  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length < 13) continue;

    const name = (r[3] || "").trim();
    const consent = (r[12] || "").trim().toLowerCase();
    if (!name || name === "asdf" || consent !== "acepto") continue;

    const mapsUrl = (r[9] || "").trim();
    let coords = null;
    if (latIdx !== -1 && lngIdx !== -1 && r[latIdx] && r[lngIdx]) {
      const lat = parseFloat(String(r[latIdx]).replace(",", "."));
      const lng = parseFloat(String(r[lngIdx]).replace(",", "."));
      if (!isNaN(lat) && !isNaN(lng)) coords = [lat, lng];
    }
    if (!coords) coords = extractCoordsFromUrl(mapsUrl);

    const rawPhone = (r[7] || "").trim();
    const phones = extractCRPhones(rawPhone);

    items.push({
      id: `${name.toLowerCase().replace(/\s+/g, "-")}-${i}`,
      name,
      category: normalizeCategory((r[4] || "Otros").trim()),
      description: (r[5] || "").trim(),
      schedule: (r[6] || "").trim(),
      rawPhone,
      whatsapp: phones.whatsapp,
      callPhone: phones.call,
      address: (r[8] || "").trim(),
      mapsUrl,
      coords,
      socials: extractLinks((r[10] || "").trim()),
      logoUrl: convertDriveImage((r[11] || "").trim()),
      district: (r[13] || "Sin distrito").trim()
    });
  }
  return items;
}

function normalizeCategory(cat) {
  if (cat.toLowerCase().startsWith("gastronom")) return "Gastronomía";
  return cat;
}

function extractCoordsFromUrl(url) {
  if (!url) return null;
  const match = url.match(/(@|[?&]q=|!3d)([-+]?\d+\.\d+)(?:,|!4d)([-+]?\d+\.\d+)/);
  if (match) return [parseFloat(match[2]), parseFloat(match[3])];
  return null;
}

function convertDriveImage(url) {
  if (!url || !url.startsWith("http")) return "";
  const match = url.match(/[?&]id=([a-zA-Z0-9_-]+)/) || url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match) return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w400`;
  return url;
}

function extractCRPhones(text) {
  const clean = text.replace(/[-\s()]/g, "");
  const matches = clean.match(/\d{8}/g) || [];
  const whatsapp = matches.find((n) => /^[5678]/.test(n)) || null;
  const call = matches[0] || null;
  return { whatsapp, call };
}

function extractLinks(text) {
  if (!text) return [];
  const raw = text.match(/(?:https?:\/\/|www\.)[^\s,]+/gi) || [];
  return raw.map((u) => (u.startsWith("http") ? u : `https://${u}`));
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

  const regex = /(\d{1,2})(?::\s*(\d{2})?)?\s*(am|pm|a\.m\.?|p\.m\.?|md)?\s*(?:a|al|-|\/|\s+)\s*(\d{1,2})(?::\s*(\d{2})?)?\s*(am|pm|a\.m\.?|p\.m\.?|md)?/g;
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
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      userLocation = [pos.coords.latitude, pos.coords.longitude];
      state.onlyNearby = true;
      btn.innerHTML = "&#128205; Cerca de mí";
      btn.classList.add("active");
      render();
    },
    () => {
      btn.innerHTML = "&#128205; Cerca de mí";
      alert("No se pudo obtener tu ubicación. Verificá los permisos de GPS.");
    },
    { enableHighAccuracy: true, timeout: 8000 }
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

function populateSelects() {
  const cats = [...new Set(allBusinesses.map((b) => b.category))].sort();
  const dists = [...new Set(allBusinesses.map((b) => b.district))].sort();

  const catSel = document.getElementById("filter-category");
  catSel.innerHTML = `<option value="">Todas las categorías (${cats.length})</option>` +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");

  const distSel = document.getElementById("filter-district");
  distSel.innerHTML = `<option value="">Todos los distritos (${dists.length})</option>` +
    dists.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
}

function getFilteredBusinesses() {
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
      const hay = `${b.name} ${b.description} ${b.category} ${b.district}`.toLowerCase();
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
  const waMsg = encodeURIComponent(`Hola ${b.name}, vi su comercio en el Catálogo Comercial de Zarcero y me gustaría hacer una consulta.`);
  const waHref = b.whatsapp ? `https://wa.me/506${b.whatsapp}?text=${waMsg}` : "";
  const openBadge = b.openStatus === true
    ? `<span class="badge open">&#128994; Abierto ahora</span>`
    : b.openStatus === false
      ? `<span class="badge closed">&#128308; Cerrado</span>`
      : `<span class="badge">&#128338; Ver horario</span>`;
  const distBadge = b.distanceKm !== null
    ? `<span class="badge dist">&#128205; a ${b.distanceKm.toFixed(1)} km</span>`
    : "";

  const imgHtml = b.logoUrl
    ? `<img class="card-logo" src="${escapeHtml(b.logoUrl)}" alt="${escapeHtml(b.name)}" loading="lazy" onerror="this.style.display='none'" />`
    : `<div class="card-logo" style="display:flex;align-items:center;justify-content:center;font-size:1.5rem;">&#127978;</div>`;

  return `
    <article class="card">
      <div class="card-head">
        ${imgHtml}
        <div class="card-title-wrap">
          <div class="card-title">${escapeHtml(b.name)}</div>
          <div class="card-meta">${escapeHtml(b.category)} &bull; ${escapeHtml(b.district)}</div>
        </div>
        <button class="fav-btn" onclick="toggleFav('${escapeHtml(b.id)}')" aria-label="Favorito">
          ${isFav ? "&#10084;&#65039;" : "&#129293;"}
        </button>
      </div>

      <div class="badges">${openBadge}${distBadge}</div>
      ${b.description ? `<p class="card-desc">${escapeHtml(b.description)}</p>` : ""}
      ${b.address ? `<div class="card-info">&#128204; ${escapeHtml(b.address)}</div>` : ""}
      ${b.schedule ? `<div class="card-info">&#128338; ${escapeHtml(b.schedule)}</div>` : ""}

      <div class="card-actions">
        ${waHref ? `<a class="btn-action btn-wa" href="${waHref}" target="_blank" rel="noopener">&#128172; WhatsApp</a>` : ""}
        ${b.callPhone ? `<a class="btn-action" href="tel:+506${b.callPhone}">&#128222; Llamar</a>` : ""}
        ${b.mapsUrl ? `<a class="btn-action btn-map" href="${escapeHtml(b.mapsUrl)}" target="_blank" rel="noopener">&#128506;&#65039; Cómo llegar</a>` : ""}
        ${b.socials[0] ? `<a class="btn-action" href="${escapeHtml(b.socials[0])}" target="_blank" rel="noopener">&#127760; Red / Web</a>` : ""}
        <button class="btn-action" onclick="shareBusiness('${escapeHtml(b.id)}')">&#128279; Compartir</button>
      </div>
    </article>
  `;
}

window.toggleFav = function (id) {
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  localStorage.setItem("sheetmap_favs", JSON.stringify([...favorites]));
  render();
};

window.shareBusiness = async function (id) {
  const b = allBusinesses.find((x) => x.id === id);
  if (!b) return;
  const text = `${b.name} (${b.district})\n${b.description}\n${b.address}\n${b.mapsUrl || window.location.href}`;
  if (navigator.share) {
    try { await navigator.share({ title: b.name, text, url: b.mapsUrl || window.location.href }); } catch {}
  } else if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    alert("Información copiada al portapapeles");
  }
};

function initMap() {
  if (map) return;
  map = L.map("map").setView(DEFAULT_CENTER, 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap"
  }).addTo(map);
  markersLayer = L.layerGroup().addTo(map);
}

function renderMap(list = getFilteredBusinesses()) {
  if (!map || !markersLayer) return;
  markersLayer.clearLayers();

  if (userLocation) {
    L.circleMarker(userLocation, { radius: 8, color: "#0284c7", fillOpacity: 0.9 })
      .bindPopup("Estás aquí")
      .addTo(markersLayer);
  }

  const bounds = [];
  list.forEach((b) => {
    if (!b.coords) return;
    bounds.push(b.coords);
    const waLink = b.whatsapp ? `<br><a href="https://wa.me/506${b.whatsapp}" target="_blank">WhatsApp</a>` : "";
    const gMaps = b.mapsUrl ? ` | <a href="${escapeHtml(b.mapsUrl)}" target="_blank">Maps</a>` : "";
    L.marker(b.coords)
      .bindPopup(`<strong>${escapeHtml(b.name)}</strong><br>${escapeHtml(b.category)} (${escapeHtml(b.district)})${waLink}${gMaps}`)
      .addTo(markersLayer);
  });

  const infoEl = document.getElementById("map-info");
  if (list.length > bounds.length) {
    infoEl.textContent = `Mostrando ${bounds.length} de ${list.length} con GPS (ejecutá resolverCoordenadas en el Sheet para ver todos)`;
    infoEl.classList.remove("hidden");
  } else {
    infoEl.classList.add("hidden");
  }

  if (bounds.length > 0) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
