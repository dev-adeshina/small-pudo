/**
 * Selects a public-estimate route anchor from already-authorized PUDO records.
 * Prefer a PUDO in the selected city; if none exists, use the nearest eligible
 * PUDO in the selected state, measured from the selected city's map point.
 */
function normalize(value) {
  return String(value ?? "").trim().toLocaleLowerCase("en-NG").replace(/\\s+/g, " ");
}

export function distanceBetweenCoordinatesKm(a, b) {
  const toRadians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = toRadians(b.latitude - a.latitude);
  const longitudeDelta = toRadians(b.longitude - a.longitude);
  const firstLatitude = toRadians(a.latitude);
  const secondLatitude = toRadians(b.latitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function selectNearestOperationalPudo({ locations, city, state, cityCoordinates }) {
  const stateKey = normalize(state);
  const cityKey = normalize(city);
  const eligibleInState = (Array.isArray(locations) ? locations : []).filter((location) => {
    const latitude = location?.coordinates?.latitude;
    const longitude = location?.coordinates?.longitude;
    return normalize(location?.state) === stateKey &&
      Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
      Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
  });
  const inSelectedCity = eligibleInState.filter((location) => normalize(location.city) === cityKey);
  const pool = inSelectedCity.length > 0 ? inSelectedCity : eligibleInState;
  if (!pool.length) return null;

  return pool.map((location) => ({
    ...location,
    distanceFromSelectedCityKm: distanceBetweenCoordinatesKm(cityCoordinates, location.coordinates),
  })).sort((a, b) =>
    a.distanceFromSelectedCityKm - b.distanceFromSelectedCityKm ||
    String(a.name ?? "").localeCompare(String(b.name ?? "")) ||
    String(a.locationId ?? "").localeCompare(String(b.locationId ?? "")),
  )[0];
}
