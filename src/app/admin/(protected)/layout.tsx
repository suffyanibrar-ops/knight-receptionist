import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getPlatformAdmin } from "@/auth/platform";
import { platformSignOut } from "@/app/admin/actions";
import { Button } from "@/ui";
import { AdminShell } from "./admin-shell";
import { AdminThemeToggle } from "./admin-theme-toggle";
import { ThemeProvider } from "@/app/(app)/theme-provider";

// Session-dependent: reads the platform admin cookie.
export const instant = false;

export const metadata: Metadata = { title: "Platform admin — Knight Reception AI" };

export default async function AdminProtectedLayout({ children }: { children: React.ReactNode }) {
  // Explicit dynamic escape hatch: the session check queries `new Date()` for
  // token expiry, which is unstable during the prerender pass — this subtree is
  // always rendered at request time, never prerendered.
  await connection();
  const admin = await getPlatformAdmin();
  // Authorization lives here and is re-enforced inside every page and action;
  // the URL being known does not grant anything.
  if (!admin) redirect("/admin/login");

  return (
    <ThemeProvider>
      <AdminShell
        actions={
          <>
            <AdminThemeToggle />
            <form action={platformSignOut}>
              <Button type="submit" variant="secondary" size="sm">
                Sign out
              </Button>
            </form>
          </>
        }
      >
        {children}
      </AdminShell>
    </ThemeProvider>
  );
}
