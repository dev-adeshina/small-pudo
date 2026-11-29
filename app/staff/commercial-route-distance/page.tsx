import { redirect } from "next/navigation";

/**
 * Legacy commercial route-distance review is not part of the staging workflow.
 * DEC-047 uses reviewed operational coverage evidence; Google Maps road
 * snapshots are calculated separately from the Admin shipment workspace.
 */
export default function CommercialRouteDistancePage() {
  redirect("/staff/commercial-quotation-readiness");
}
