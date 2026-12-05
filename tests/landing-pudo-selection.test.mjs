import test from "node:test";
import assert from "node:assert/strict";

import {
  distanceBetweenCoordinatesKm,
  selectNearestOperationalPudo,
} from "../lib/shipment/landing-pudo-selection.mjs";

const cityCoordinates = { latitude: 6.5, longitude: 3.4 };

test("prefers the nearest eligible PUDO in the selected city", () => {
  const selected = selectNearestOperationalPudo({
    city: "Ikeja",
    state: "Lagos",
    cityCoordinates,
    locations: [
      { locationId: "other-city", name: "Surulere", city: "Surulere", state: "Lagos", coordinates: { latitude: 6.45, longitude: 3.3 } },
      { locationId: "far-ikeja", name: "Ikeja Far", city: "Ikeja", state: "Lagos", coordinates: { latitude: 6.7, longitude: 3.6 } },
      { locationId: "near-ikeja", name: "Ikeja Near", city: "Ikeja", state: "Lagos", coordinates: { latitude: 6.51, longitude: 3.41 } },
    ],
  });
  assert.equal(selected.locationId, "near-ikeja");
});

test("falls back to the nearest eligible PUDO elsewhere in the selected state", () => {
  const selected = selectNearestOperationalPudo({
    city: "Bariga",
    state: "Lagos",
    cityCoordinates,
    locations: [
      { locationId: "ibadan", name: "Ibadan", city: "Ibadan", state: "Oyo", coordinates: { latitude: 7.38, longitude: 3.9 } },
      { locationId: "far", name: "Far Lagos", city: "Badagry", state: "Lagos", coordinates: { latitude: 6.4, longitude: 2.9 } },
      { locationId: "near", name: "Nearby Lagos", city: "Ikeja", state: "Lagos", coordinates: { latitude: 6.52, longitude: 3.42 } },
    ],
  });
  assert.equal(selected.locationId, "near");
});

test("returns null when no eligible location has valid coordinates in the selected state", () => {
  const selected = selectNearestOperationalPudo({
    city: "Ikeja",
    state: "Lagos",
    cityCoordinates,
    locations: [
      { locationId: "other", city: "Ibadan", state: "Oyo", coordinates: { latitude: 7.38, longitude: 3.9 } },
      { locationId: "missing-geo", city: "Ikeja", state: "Lagos", coordinates: null },
    ],
  });
  assert.equal(selected, null);
});

test("calculates geographic distance in kilometres", () => {
  assert.ok(distanceBetweenCoordinatesKm(
    { latitude: 6.5244, longitude: 3.3792 },
    { latitude: 7.3775, longitude: 3.9470 },
  ) > 100);
});
