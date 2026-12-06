import { redirect } from "next/navigation";

/**
 * Legacy manually maintained route-distance workspace is retired in staging.
 * Road distance is now calculated by Google Maps from the exact shipment.
 */
export default function AdminCommercialRouteDistancePage() {
  redirect("/admin/shipments");
}
