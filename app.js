'use strict';

// ── DOM refs ──────────────────────────────────────────────────────────────────
const locateBtn    = document.getElementById('locate-btn');
const btnLabel     = document.getElementById('btn-label');
const statusMsg    = document.getElementById('status-msg');
const resultsList  = document.getElementById('results-list');
const resultsTitle = document.getElementById('results-title');
const noResults    = document.getElementById('no-results');
const radiusSelect = document.getElementById('radius-select');

// ── Leaflet map setup ─────────────────────────────────────────────────────────
const map = L.map('map', { zoomControl: true }).setView([20, 0], 2);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  maxZoom: 19,
}).addTo(map);

// Custom pineapple-style marker for the user
const userIcon = L.divIcon({
  html: '<div class="user-marker">📍</div>',
  className: '',
  iconSize: [32, 32],
  iconAnchor: [16, 32],
});

// Cocktail glass marker for bars
const barIcon = L.divIcon({
  html: '<div class="bar-marker">🍹</div>',
  className: '',
  iconSize: [32, 32],
  iconAnchor: [16, 32],
});

// Inject marker styles
const markerStyle = document.createElement('style');
markerStyle.textContent = `
  .user-marker, .bar-marker {
    font-size: 1.7rem;
    line-height: 1;
    filter: drop-shadow(1px 2px 2px rgba(0,0,0,.3));
  }
`;
document.head.appendChild(markerStyle);

let userMarker = null;
const barMarkers = [];

// ── State ─────────────────────────────────────────────────────────────────────
let searching = false;

// ── Helpers ───────────────────────────────────────────────────────────────────
function setStatus(msg, isError = false) {
  statusMsg.textContent = msg;
  statusMsg.className = 'status-msg' + (isError ? ' error' : '');
}

function setLoading(loading) {
  searching = loading;
  locateBtn.disabled = loading;
  if (loading) {
    btnLabel.textContent = 'Searching…';
    locateBtn.innerHTML = '<span class="spinner"></span><span id="btn-label">Searching…</span>';
  } else {
    locateBtn.innerHTML = '<span class="btn-icon">📍</span><span id="btn-label">Find Piña Coladas Near Me!</span>';
  }
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function clearBarMarkers() {
  barMarkers.forEach(m => map.removeLayer(m));
  barMarkers.length = 0;
}

function placeTypeLabel(tags) {
  if (tags.amenity === 'bar')        return 'bar';
  if (tags.amenity === 'pub')        return 'pub';
  if (tags.amenity === 'restaurant') return 'restaurant';
  if (tags.amenity === 'cafe')       return 'café';
  if (tags.amenity === 'nightclub')  return 'nightclub';
  return tags.amenity || 'venue';
}

function mapsLink(lat, lon, name) {
  const q = encodeURIComponent(name || `${lat},${lon}`);
  return `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=`;
}

// ── Overpass API query ────────────────────────────────────────────────────────
async function fetchNearbyBars(lat, lon, radiusMeters) {
  const query = `
    [out:json][timeout:30];
    (
      nwr["amenity"~"^(bar|pub|nightclub)$"](around:${radiusMeters},${lat},${lon});
      nwr["amenity"="restaurant"]["cuisine"~"cocktail|tropical|caribbean",i](around:${radiusMeters},${lat},${lon});
      nwr["amenity"="cafe"]["drink:cocktail"="yes"](around:${radiusMeters},${lat},${lon});
    );
    out center;
  `.trim();

  const url = 'https://overpass-api.de/api/interpreter';
  const response = await fetch(url, {
    method: 'POST',
    body: query,
  });

  if (!response.ok) throw new Error('Overpass API error');
  const data = await response.json();
  // Overpass reports timeouts as a 200 response with a "remark" and missing results
  if (data.remark && !data.elements?.length) throw new Error(data.remark);
  return data.elements.map(el => ({ ...el, ...el.center }));
}

// ── Render results ────────────────────────────────────────────────────────────
function renderResults(places, userLat, userLon) {
  resultsList.innerHTML = '';
  clearBarMarkers();

  if (places.length === 0) {
    resultsTitle.classList.add('hidden');
    noResults.classList.remove('hidden');
    return;
  }

  noResults.classList.add('hidden');
  resultsTitle.classList.remove('hidden');

  // Sort by distance
  places.sort((a, b) => a._dist - b._dist);

  places.forEach((place, i) => {
    const name = place.tags.name || 'Unnamed Venue';
    const dist = formatDistance(place._dist);
    const type = placeTypeLabel(place.tags);
    const lat  = place.lat;
    const lon  = place.lon;

    // Map marker
    const marker = L.marker([lat, lon], { icon: barIcon }).addTo(map);
    marker.bindPopup(`<strong>${escHtml(name)}</strong><br>${dist} away`);
    barMarkers.push(marker);

    // Card
    const card = document.createElement('div');
    card.className = 'result-card';
    card.innerHTML = `
      <div class="card-icon">🍹</div>
      <div class="card-body">
        <div class="card-name">${escHtml(name)}</div>
        <div class="card-meta">
          <span class="card-distance">${dist}</span>
          <span class="card-type">${escHtml(type)}</span>
        </div>
        <a class="card-directions"
           href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}"
           target="_blank" rel="noopener">
          ↗ Get directions
        </a>
      </div>
    `;
    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-directions')) return;
      map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' });
      map.flyTo([lat, lon], 17, { animate: true, duration: 1 });
      marker.openPopup();
    });

    resultsList.appendChild(card);
  });

  const bounds = L.latLngBounds([[userLat, userLon], ...places.map(p => [p.lat, p.lon])]);
  map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
}

function escHtml(str) {
  return str.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// ── Main locate flow ──────────────────────────────────────────────────────────
async function locate() {
  if (searching) return;
  setLoading(true);
  setStatus('Getting your location…');

  let coords;
  try {
    coords = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 10000,
      });
    });
  } catch (err) {
    setStatus('Could not get your location. Please allow location access and try again.', true);
    setLoading(false);
    return;
  }

  const { latitude: lat, longitude: lon } = coords.coords;
  const radius = Number(radiusSelect.value);

  // Place user marker and zoom
  if (userMarker) map.removeLayer(userMarker);
  userMarker = L.marker([lat, lon], { icon: userIcon }).addTo(map);
  userMarker.bindPopup('<strong>You are here 📍</strong>').openPopup();
  map.flyTo([lat, lon], 15, { animate: true, duration: 1.2 });

  setStatus('Searching for bars and cocktail spots…');

  let places;
  try {
    places = await fetchNearbyBars(lat, lon, radius);
  } catch (err) {
    setStatus('The bar search is busy or unreachable. Wait a minute and try again, or pick a smaller radius.', true);
    setLoading(false);
    return;
  }

  // Attach distances
  places.forEach(p => {
    p._dist = haversineMeters(lat, lon, p.lat, p.lon);
  });

  const count = places.length;
  setStatus(count > 0
    ? `Found ${count} spot${count !== 1 ? 's' : ''} — time for a Piña Colada! 🍹`
    : 'No spots found. Try increasing the search radius.');

  renderResults(places, lat, lon);
  setLoading(false);
}

// ── Event listeners ───────────────────────────────────────────────────────────
locateBtn.addEventListener('click', locate);

// Check geolocation support on load
if (!navigator.geolocation) {
  setStatus('Your browser does not support geolocation.', true);
  locateBtn.disabled = true;
}
