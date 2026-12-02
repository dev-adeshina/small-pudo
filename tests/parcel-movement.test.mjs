import test from "node:test";
import assert from "node:assert/strict";
import { transitionParcelCustody, getParcelHandoverRule, isOptionalLocalService, isSelectedProviderHandover } from "../lib/shipment/parcel-movement.mjs";
import { custodyTransition } from "../lib/shipment/parcel-timeline.mjs";

test("Address to Address supports optional origin collection and destination delivery", () => {
  let custody = transitionParcelCustody({ handoverType: "origin_collection", currentCustody: "none", serviceType: "door_to_door" });
  assert.equal(custody, "origin_local_transport");
  custody = transitionParcelCustody({ handoverType: "origin_collection_arrived", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "origin_local_transport");
  custody = custodyTransition("intake_accepted", custody);
  assert.equal(custody, "origin_pudo");
  custody = transitionParcelCustody({ handoverType: "origin_dispatch", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "origin_dispatch_transport");
  custody = transitionParcelCustody({ handoverType: "provider_received_from_origin_dispatch", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "intercity_transport_provider");
  custody = transitionParcelCustody({ handoverType: "provider_delivery", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "destination_pudo");
  custody = transitionParcelCustody({ handoverType: "destination_delivery", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "destination_delivery_transport");
  custody = transitionParcelCustody({ handoverType: "recipient_delivery", currentCustody: custody, serviceType: "door_to_door" });
  assert.equal(custody, "recipient");
});

test("PUDO to PUDO supports direct provider pickup and direct provider delivery", () => {
  let custody = transitionParcelCustody({ handoverType: "provider_pickup", currentCustody: "origin_pudo", serviceType: "pudo_to_pudo" });
  assert.equal(custody, "intercity_transport_provider");
  custody = transitionParcelCustody({ handoverType: "provider_delivery", currentCustody: custody, serviceType: "pudo_to_pudo" });
  assert.equal(custody, "destination_pudo");
  custody = transitionParcelCustody({ handoverType: "recipient_collection", currentCustody: custody, serviceType: "pudo_to_pudo" });
  assert.equal(custody, "recipient");
});

test("PUDO dispatch and destination collection are distinct physical handovers", () => {
  let custody = transitionParcelCustody({ handoverType: "origin_dispatch", currentCustody: "origin_pudo", serviceType: "pudo_to_pudo" });
  assert.equal(custody, "origin_dispatch_transport");
  custody = transitionParcelCustody({ handoverType: "provider_received_from_origin_dispatch", currentCustody: custody, serviceType: "pudo_to_pudo" });
  assert.equal(custody, "intercity_transport_provider");
  custody = transitionParcelCustody({ handoverType: "destination_collection", currentCustody: custody, serviceType: "pudo_to_pudo" });
  assert.equal(custody, "destination_collection_transport");
  custody = transitionParcelCustody({ handoverType: "destination_collection_received", currentCustody: custody, serviceType: "pudo_to_pudo" });
  assert.equal(custody, "destination_pudo");
});

test("destination inspection is a non-custodial step after destination PUDO receipt", () => {
  assert.equal(transitionParcelCustody({ handoverType: "destination_inspection_recorded", currentCustody: "destination_pudo", serviceType: "pudo_to_pudo" }), "destination_pudo");
  assert.throws(() => transitionParcelCustody({ handoverType: "destination_inspection_recorded", currentCustody: "intercity_transport_provider", serviceType: "pudo_to_pudo" }));
});

test("invalid service stages and wrong current custodian fail closed", () => {
  assert.throws(() => transitionParcelCustody({ handoverType: "origin_collection", currentCustody: "none", serviceType: "pudo_to_pudo" }));
  assert.throws(() => transitionParcelCustody({ handoverType: "provider_pickup", currentCustody: "origin_local_transport", serviceType: "pudo_to_pudo" }));
  assert.throws(() => transitionParcelCustody({ handoverType: "destination_delivery", currentCustody: "destination_pudo", serviceType: "pudo_to_pudo" }));
  assert.equal(getParcelHandoverRule("made_up"), null);
});


test("Address to PUDO supports origin collection but ends with recipient collection at destination", () => {
  let custody = transitionParcelCustody({ handoverType: "origin_collection", currentCustody: "none", serviceType: "door_to_pudo" });
  custody = transitionParcelCustody({ handoverType: "origin_collection_arrived", currentCustody: custody, serviceType: "door_to_pudo" });
  custody = custodyTransition("intake_accepted", custody);
  custody = transitionParcelCustody({ handoverType: "provider_pickup", currentCustody: custody, serviceType: "door_to_pudo" });
  custody = transitionParcelCustody({ handoverType: "provider_delivery", currentCustody: custody, serviceType: "door_to_pudo" });
  custody = transitionParcelCustody({ handoverType: "destination_inspection_recorded", currentCustody: custody, serviceType: "door_to_pudo" });
  custody = transitionParcelCustody({ handoverType: "recipient_collection", currentCustody: custody, serviceType: "door_to_pudo" });
  assert.equal(custody, "recipient");
});

test("PUDO to Address supports final local delivery after destination inspection", () => {
  let custody = transitionParcelCustody({ handoverType: "provider_pickup", currentCustody: "origin_pudo", serviceType: "pudo_to_door" });
  custody = transitionParcelCustody({ handoverType: "provider_delivery", currentCustody: custody, serviceType: "pudo_to_door" });
  custody = transitionParcelCustody({ handoverType: "destination_inspection_recorded", currentCustody: custody, serviceType: "pudo_to_door" });
  custody = transitionParcelCustody({ handoverType: "destination_delivery", currentCustody: custody, serviceType: "pudo_to_door" });
  custody = transitionParcelCustody({ handoverType: "recipient_delivery", currentCustody: custody, serviceType: "pudo_to_door" });
  assert.equal(custody, "recipient");
});

test("local collection and delivery are optional service-specific operations", () => {
  assert.equal(isOptionalLocalService("pudo_to_pudo", "origin_collection"), false);
  assert.equal(isOptionalLocalService("door_to_pudo", "origin_collection"), true);
  assert.equal(isOptionalLocalService("pudo_to_door", "destination_delivery"), true);
  assert.equal(isOptionalLocalService("door_to_door", "destination_delivery"), true);
});


test("physical provider handovers must match the customer's selected arrangements", () => {
  const direct = { originProviderHandover: "provider_pickup", destinationProviderHandover: "provider_delivery" };
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_pickup", serviceOptions: direct }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "origin_dispatch", serviceOptions: direct }), false);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_delivery", serviceOptions: direct }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "destination_collection", serviceOptions: direct }), false);
  const station = { originProviderHandover: "pudo_dispatch", destinationProviderHandover: "pudo_collection" };
  assert.equal(isSelectedProviderHandover({ handoverType: "origin_dispatch", serviceOptions: station }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_received_from_origin_dispatch", serviceOptions: station }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_pickup", serviceOptions: station }), false);
  assert.equal(isSelectedProviderHandover({ handoverType: "destination_collection", serviceOptions: station }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "destination_collection_received", serviceOptions: station }), true);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_delivery", serviceOptions: station }), false);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_pickup", serviceOptions: { originProviderHandover: "unknown" } }), false);
  assert.equal(isSelectedProviderHandover({ handoverType: "provider_pickup", serviceOptions: "invalid" }), false);
});
