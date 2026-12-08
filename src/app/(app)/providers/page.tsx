import { redirect } from "next/navigation";

// Real-world readiness: this route is a legacy placeholder path. The live
// module lives under /settings/* — send visitors there instead of a stub.
export const instant = false;

export default function Page() {
  redirect("/settings/providers");
}
