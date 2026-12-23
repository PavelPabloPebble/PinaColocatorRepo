'use strict';

const locateBtn    = document.getElementById('locate-btn');
const statusMsg    = document.getElementById('status-msg');
const resultsList  = document.getElementById('results-list');
const resultsTitle = document.getElementById('results-title');
const noResults    = document.getElementById('no-results');
const radiusSelect = document.getElementById('radius-select');

const SEARCH_TEXT = 'piña colada cocktails';
const MAX_RESULTS = 20; // Google's limit per search

let map;
let infoWindow;
let userMarker = null;
let barMarkers = [];
let keyRejected = false;

// ── Helpers ───────────────────────────────────────────────────────────────────
function setStatus(msg, isError = false) {
  statusMsg.textContent = msg;
  statusMsg.className = 'status-msg' + (isError ? ' error' : '');
}

function setLoading(loading) {
  locateBtn.disabled = loading || keyRejected;
  locateBtn.innerHTML = loading
    ? '<span class="spinner"></span><span>Searching…</span>'
    : '<span class="btn-icon">📍</span><span>Find Piña Coladas Near Me!</span>';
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

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function boundsAround({ lat, lng }, radiusMeters) {
  const dLat = radiusMeters / 111320;
  const dLng = dLat / Math.cos(lat * Math.PI / 180);
  return { north: lat + dLat, south: lat - dLat, east: lng + dLng, west: lng - dLng };
}

// ── Google Maps ───────────────────────────────────────────────────────────────
function loadGoogleMaps() {
  return new Promise((resolve, reject) => {
    window.onGoogleMapsReady = resolve;
    const params = new URLSearchParams({
      key: GOOGLE_MAPS_API_KEY,
      v: 'weekly',
      loading: 'async',
      libraries: 'marker,places',
      callback: 'onGoogleMapsReady',
    });
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.onerror = () => reject(new Error('Google Maps did not load'));
    document.head.appendChild(script);
  });
}

// Google calls this by name when it refuses the key
window.gm_authFailure = () => {
  keyRejected = true;
  locateBtn.disabled = true;
  setStatus('Google refused the key. Check that billing is on, Maps JavaScript API is enabled, and the key allows this website address.', true);
};

function addMarker(position, emoji, title) {
  return new google.maps.marker.AdvancedMarkerElement({
    map,
    position,
    title,
    content: el('div', 'map-marker', emoji),
    gmpClickable: true,
  });
}

function openInfo(marker, title, detail) {
  const box = el('div', 'map-info');
  box.append(el('strong', '', title));
  if (detail) box.append(el('div', '', detail));
  infoWindow.setContent(box);
  infoWindow.open({ map, anchor: marker });
}

// Google's own Place.isOpen() only exists in the beta version of the Maps API
function isOpenNow({ regularOpeningHours, utcOffsetMinutes }, now = new Date()) {
  const periods = regularOpeningHours?.periods;
  if (!periods?.length || utcOffsetMinutes == null) return undefined;

  const WEEK = 7 * 24 * 60;
  const local = new Date(now.getTime() + utcOffsetMinutes * 60000);
  const minuteOfWeek = t => (t.day * 24 + t.hour) * 60 + t.minute;
  const current = minuteOfWeek({
    day: local.getUTCDay(), hour: local.getUTCHours(), minute: local.getUTCMinutes(),
  });

  return periods.some(({ open, close }) => {
    if (!close) return true; // open 24 hours
    const start = minuteOfWeek(open);
    const length = (minuteOfWeek(close) - start + WEEK) % WEEK;
    return (current - start + WEEK) % WEEK < length;
  });
}

async function searchPlaces(center, radiusMeters) {
  const { places } = await google.maps.places.Place.searchByText({
    textQuery: SEARCH_TEXT,
    fields: ['displayName', 'location', 'primaryTypeDisplayName', 'rating',
             'userRatingCount', 'businessStatus', 'regularOpeningHours', 'utcOffsetMinutes'],
    locationRestriction: boundsAround(center, radiusMeters),
    maxResultCount: MAX_RESULTS,
  });

  const results = places
    .filter(place => place.location && place.businessStatus !== 'CLOSED_PERMANENTLY')
    .map(place => ({
      place,
      name: place.displayName || 'Unnamed Venue',
      distance: haversineMeters(center.lat, center.lng, place.location.lat(), place.location.lng()),
      isOpen: isOpenNow(place),
    }));

  // The search area is a square, so trim its corners
  return results
    .filter(r => r.distance <= radiusMeters)
    .sort((a, b) => a.distance - b.distance);
}

// ── Render results ────────────────────────────────────────────────────────────
function clearResults() {
  resultsList.replaceChildren();
  barMarkers.forEach(m => { m.map = null; });
  barMarkers = [];
  infoWindow.close();
  resultsTitle.classList.add('hidden');
  noResults.classList.add('hidden');
}

function renderCard({ place, name, distance, isOpen }) {
  const meta = el('div', 'card-meta');
  meta.append(el('span', 'card-distance', formatDistance(distance)));
  if (place.primaryTypeDisplayName) meta.append(el('span', 'card-type', place.primaryTypeDisplayName));
  if (place.rating) meta.append(el('span', '', `⭐ ${place.rating} (${place.userRatingCount})`));
  if (isOpen !== undefined) {
    meta.append(el('span', isOpen ? 'card-open' : 'card-closed', isOpen ? 'Open now' : 'Closed now'));
  }

  const directions = el('a', 'card-directions', '↗ Get directions');
  directions.href = 'https://www.google.com/maps/dir/?' + new URLSearchParams({
    api: '1',
    destination: name,
    destination_place_id: place.id,
  });
  directions.target = '_blank';
  directions.rel = 'noopener';

  const body = el('div', 'card-body');
  body.append(el('div', 'card-name', name), meta, directions);
  const card = el('div', 'result-card');
  card.append(el('div', 'card-icon', '🍹'), body);
  return card;
}

function renderResults(results, center) {
  if (results.length === 0) {
    noResults.classList.remove('hidden');
    return;
  }
  resultsTitle.classList.remove('hidden');

  const bounds = new google.maps.LatLngBounds();
  bounds.extend(center);

  results.forEach(result => {
    const { place, name, distance } = result;
    const marker = addMarker(place.location, '🍹', name);
    const showInfo = () => openInfo(marker, name, `${formatDistance(distance)} away`);
    marker.addEventListener('gmp-click', showInfo);
    barMarkers.push(marker);
    bounds.extend(place.location);

    const card = renderCard(result);
    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-directions')) return;
      map.getDiv().scrollIntoView({ behavior: 'smooth', block: 'center' });
      map.setZoom(17);
      map.panTo(place.location);
      showInfo();
    });
    resultsList.append(card);
  });

  map.fitBounds(bounds, 40);
}

// ── Main flow ─────────────────────────────────────────────────────────────────
async function locate() {
  setLoading(true);
  clearResults();
  setStatus('Getting your location…');

  let center;
  try {
    const { coords } = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 10000,
      });
    });
    center = { lat: coords.latitude, lng: coords.longitude };
  } catch {
    setStatus('Could not get your location. Please allow location access and try again.', true);
    setLoading(false);
    return;
  }

  if (userMarker) userMarker.map = null;
  userMarker = addMarker(center, '📍', 'You are here');
  map.setCenter(center);
  map.setZoom(14);

  setStatus('Searching for piña coladas…');
  try {
    const results = await searchPlaces(center, Number(radiusSelect.value));
    renderResults(results, center);
    setStatus(results.length > 0
      ? `Found ${results.length} spot${results.length !== 1 ? 's' : ''} — time for a Piña Colada! 🍹`
      : 'No spots found. Try increasing the search radius.');
  } catch (err) {
    console.error(err);
    setStatus(`Google search failed. Check that Places API (New) is enabled and today's search limit isn't used up. (${err.message})`, true);
  }
  setLoading(false);
}

async function start() {
  locateBtn.disabled = true;
  if (!GOOGLE_MAPS_API_KEY) {
    setStatus('Almost ready! Add your Google Maps key to config.js to switch the app on.', true);
    return;
  }
  try {
    await loadGoogleMaps();
  } catch {
    setStatus('Google Maps could not load. Check your internet connection and refresh the page.', true);
    return;
  }
  map = new google.maps.Map(document.getElementById('map'), {
    center: { lat: 20, lng: 0 },
    zoom: 2,
    mapId: 'DEMO_MAP_ID', // advanced markers need a map ID; Google provides this one
    streetViewControl: false,
    mapTypeControl: false,
  });
  infoWindow = new google.maps.InfoWindow();
  locateBtn.disabled = keyRejected;
}

locateBtn.addEventListener('click', locate);
start();
