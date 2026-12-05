import { redirect } from "next/navigation";

export default function IncomingParcelsRedirect() {
  redirect("/pudo-partner/parcel-operations?stage=incoming");
}
