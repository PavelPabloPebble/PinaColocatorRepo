'use strict';

const locateBtn    = document.getElementById('locate-btn');
const statusMsg    = document.getElementById('status-msg');
const resultsList  = document.getElementById('results-list');
const resultsTitle = document.getElementById('results-title');
const noResults    = document.getElementById('no-results');
const placeForm    = document.getElementById('place-form');
const placeInput   = document.getElementById('place-input');
const suggestions  = document.getElementById('suggestions');
const mapHint      = document.getElementById('map-hint');
const emptyHint    = document.getElementById('empty-hint');
const placeBtn     = document.getElementById('place-btn');
const radiusSelect = document.getElementById('radius-select');

const SEARCH_TEXT = 'piña colada cocktails';
const MAX_RESULTS = 20; // Google's limit per search

let map;
let infoWindow;
let centerMarker = null;
let droppedPin = null;
let barMarkers = [];
let activeItems = [];
let keyRejected = false;

// An error whose message is ready to show as is
class UserError extends Error {}

// ── Helpers ───────────────────────────────────────────────────────────────────
function setStatus(msg, isError = false) {
  statusMsg.textContent = msg;
  statusMsg.className = 'status-msg' + (isError ? ' error' : '');
}

function setButtonsDisabled(disabled) {
  locateBtn.disabled = disabled;
  placeBtn.disabled = disabled;
}

function setLoading(loading) {
  setButtonsDisabled(loading || keyRejected);
  placeBtn.textContent = loading ? 'Searching…' : 'Search';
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
  setButtonsDisabled(true);
  setStatus('Google refused the key. Check that billing is on, Maps JavaScript API is enabled, and the key allows this website address.', true);
};

function addMarker(position, label, title, className = '') {
  return new google.maps.marker.AdvancedMarkerElement({
    map,
    position,
    title,
    content: el('div', `map-marker ${className}`, label),
    gmpClickable: true,
  });
}

function setActive(...nodes) {
  activeItems.forEach(node => node.classList.remove('is-active'));
  activeItems = nodes;
  activeItems.forEach(node => node.classList.add('is-active'));
}

function openInfo(marker, title, detail) {
  removeDroppedPin();
  infoWindow.setHeaderContent(el('strong', 'map-info-title', title));
  infoWindow.setContent(el('div', 'map-info', detail));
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
  removeDroppedPin();
  resultsTitle.classList.add('hidden');
  noResults.classList.add('hidden');
  emptyHint.classList.add('hidden');
}

function coladaIcon(kind) {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'colada');
  const use = document.createElementNS(svgNs, 'use');
  use.setAttribute('href', `#colada-${kind}`);
  svg.append(use);
  return svg;
}

function renderRating(rating, count) {
  const coladas = Math.round(rating * 2) / 2;
  const glasses = el('span', 'coladas');
  glasses.setAttribute('role', 'img');
  glasses.setAttribute('aria-label', `${coladas} out of 5 piña coladas`);
  for (let i = 0; i < 5; i++) {
    const left = coladas - i;
    glasses.append(coladaIcon(left >= 1 ? 'full' : left > 0 ? 'half' : 'empty'));
  }
  const box = el('span', 'rating');
  box.append(glasses, `${rating} (${count})`);
  return box;
}

function renderCard({ place, name, distance, isOpen }, number) {
  const meta = el('div', 'card-meta');
  meta.append(el('span', 'card-distance', formatDistance(distance)));
  if (place.primaryTypeDisplayName) meta.append(el('span', 'card-type', place.primaryTypeDisplayName));
  if (place.rating) meta.append(renderRating(place.rating, place.userRatingCount));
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
  const title = el('button', 'card-name', name);
  title.type = 'button';
  body.append(title, meta, directions);
  const card = el('div', 'result-card');
  card.append(el('div', 'card-number', number), body);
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

  results.forEach((result, i) => {
    const { place, name, distance } = result;
    const marker = addMarker(place.location, `🍹 ${i + 1}`, name);
    const card = renderCard(result, i + 1);
    const select = () => {
      setActive(marker.content, card);
      openInfo(marker, name, `${formatDistance(distance)} away`);
    };
    barMarkers.push(marker);
    bounds.extend(place.location);

    marker.addEventListener('gmp-click', () => {
      select();
      resultsList.scrollTo({ top: card.offsetTop - resultsList.offsetTop, behavior: 'smooth' });
    });
    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-directions')) return;
      map.getDiv().scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      map.setZoom(17);
      map.panTo(place.location);
      select();
    });
    resultsList.append(card);
  });

  map.fitBounds(bounds, 40);
}

// ── Main flow ─────────────────────────────────────────────────────────────────
async function runSearch(findCenter) {
  setLoading(true);
  closeSuggestions();
  clearResults();
  try {
    const { center, title, near } = await findCenter();

    if (centerMarker) centerMarker.map = null;
    centerMarker = addMarker(center, '📍', title, 'is-center');
    map.setCenter(center);
    map.setZoom(14);

    setStatus('Searching for piña coladas…');
    const results = await searchPlaces(center, Number(radiusSelect.value));
    renderResults(results, center);
    setStatus(results.length > 0
      ? `Found ${results.length} spot${results.length !== 1 ? 's' : ''} near ${near} — time for a Piña Colada! 🍹`
      : `No spots found near ${near}. Try increasing the search radius.`);
  } catch (err) {
    console.error(err);
    setStatus(err instanceof UserError
      ? err.message
      : `Google search failed. Check that Places API (New) is enabled and today's search limit isn't used up. (${err.message})`, true);
  }
  setLoading(false);
}

async function findMyLocation() {
  setStatus('Getting your location…');
  try {
    const { coords } = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 10000,
      });
    });
    return { center: { lat: coords.latitude, lng: coords.longitude }, title: 'You are here', near: 'you' };
  } catch {
    throw new UserError('Could not get your location. Allow location access and try again, or type a place instead.');
  }
}

async function findTypedPlace(text) {
  setStatus(`Looking up “${text}”…`);
  const { places } = await google.maps.places.Place.searchByText({
    textQuery: text,
    fields: ['location', 'formattedAddress'],
    maxResultCount: 1,
  });
  if (!places[0]?.location) {
    throw new UserError(`Could not find “${text}”. Check the spelling or add the country.`);
  }
  return asCenter(places[0], places[0].formattedAddress || text);
}

async function findSuggestedPlace(prediction, name) {
  setStatus(`Looking up “${name}”…`);
  const place = prediction.toPlace();
  await place.fetchFields({ fields: ['location'] });
  if (!place.location) throw new UserError(`Could not find “${name}” on the map. Try another suggestion.`);
  return asCenter(place, name);
}

function removeDroppedPin() {
  if (droppedPin) droppedPin.map = null;
  droppedPin = null;
}

function dropPin(latLng) {
  if (locateBtn.disabled) return;
  const center = { lat: latLng.lat(), lng: latLng.lng() };
  removeDroppedPin();
  mapHint.classList.add('hidden');
  infoWindow.close();
  droppedPin = addMarker(center, '', 'Find piña coladas here', 'is-center');
  droppedPin.content.append(el('span', 'pin-label', 'Find piña coladas here'), '📍');
  droppedPin.addEventListener('gmp-click', () => {
    placeInput.value = '';
    runSearch(async () => ({ center, title: 'Your pin', near: 'your pin' }));
  });
  keepPinLabelInView(center);
}

// Nudges the map when a pin lands so close to an edge that its label would be cut off
function keepPinLabelInView({ lat, lng }) {
  const { north, south, east, west } = map.getBounds().toJSON();
  const { clientWidth: width, clientHeight: height } = map.getDiv();
  const wrap = degrees => (degrees + 360) % 360;
  const x = width * wrap(lng - west) / (wrap(east - west) || 360);
  const y = height * (north - lat) / (north - south);
  const sideRoom = 120;
  const topRoom = 100;
  const dx = Math.min(0, x - sideRoom) + Math.max(0, x - (width - sideRoom));
  const dy = Math.min(0, y - topRoom);
  if (dx || dy) map.panBy(dx, dy);
}

function asCenter(place, name) {
  return { center: { lat: place.location.lat(), lng: place.location.lng() }, title: name, near: name };
}

// ── Suggestions while typing ──────────────────────────────────────────────────
let suggestTimer;
let suggestRequest = 0; // lets a slow, outdated answer be ignored
let sessionToken = null; // Google bills one lookup's keystrokes together
let highlighted = -1;

function closeSuggestions() {
  clearTimeout(suggestTimer);
  suggestRequest++;
  highlighted = -1;
  suggestions.replaceChildren();
  suggestions.classList.add('hidden');
  placeInput.setAttribute('aria-expanded', 'false');
  placeInput.removeAttribute('aria-activedescendant');
}

function highlight(index) {
  const items = [...suggestions.children];
  highlighted = (index + items.length) % items.length;
  items.forEach((item, i) => item.setAttribute('aria-selected', String(i === highlighted)));
  placeInput.setAttribute('aria-activedescendant', items[highlighted].id);
}

function choosePrediction(prediction) {
  const name = prediction.text.text;
  placeInput.value = name;
  sessionToken = null;
  closeSuggestions();
  runSearch(() => findSuggestedPlace(prediction, name));
}

async function suggestPlaces(text) {
  const request = ++suggestRequest;
  sessionToken ??= new google.maps.places.AutocompleteSessionToken();
  let found;
  try {
    ({ suggestions: found } = await google.maps.places.AutocompleteSuggestion
      .fetchAutocompleteSuggestions({ input: text, sessionToken }));
  } catch (err) {
    console.error(err); // typing a full place name and pressing Search still works
    return;
  }
  if (request !== suggestRequest) return;

  const predictions = found.map(s => s.placePrediction).filter(Boolean);
  closeSuggestions();
  if (predictions.length === 0) return;

  predictions.forEach((prediction, i) => {
    const item = el('li', '');
    item.id = `suggestion-${i}`;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    item.append(el('span', 'suggestion-main', (prediction.mainText ?? prediction.text).text));
    if (prediction.secondaryText) {
      item.append(el('span', 'suggestion-detail', prediction.secondaryText.text));
    }
    item.addEventListener('mousedown', e => e.preventDefault()); // keep the list open until the click lands
    item.addEventListener('click', () => choosePrediction(prediction));
    suggestions.append(item);
  });
  suggestions.classList.remove('hidden');
  placeInput.setAttribute('aria-expanded', 'true');
}

placeInput.addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const text = placeInput.value.trim();
  if (text.length < 2 || !map || keyRejected) {
    closeSuggestions();
    return;
  }
  suggestTimer = setTimeout(() => suggestPlaces(text), 250);
});

placeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeSuggestions();
    return;
  }
  const items = suggestions.children;
  if (items.length === 0) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    highlight(highlighted + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    highlight(highlighted < 0 ? items.length - 1 : highlighted - 1);
  } else if (e.key === 'Enter' && highlighted >= 0) {
    e.preventDefault();
    items[highlighted].click();
  }
});

placeInput.addEventListener('blur', closeSuggestions);

async function start() {
  setButtonsDisabled(true);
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
    clickableIcons: false, // so a tap on a shop or landmark places a pin too
  });
  infoWindow = new google.maps.InfoWindow();
  map.addListener('click', e => dropPin(e.latLng));
  mapHint.classList.remove('hidden');
  setButtonsDisabled(keyRejected);
}

locateBtn.addEventListener('click', () => runSearch(findMyLocation));
placeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (placeBtn.disabled) return;
  closeSuggestions();
  const text = placeInput.value.trim();
  if (text) runSearch(() => findTypedPlace(text));
});
start();
