import { Suspense } from "react";
import { AppNav } from "@/components/nav";
import { PageLoading } from "@/components/page-loading";
import { pipelineHealth } from "@/lib/queries/pipeline";
import { requireOwner } from "@/lib/supabase/server";
import { signOut } from "./actions";
import { SubmitButton } from "@/components/submit-button";

/** Per-request owner check. Everything below it is private, so it streams inside Suspense. */
async function Shell({ children }: { children: React.ReactNode }) {
  const { owner, email, supabase } = await requireOwner();
  if (!owner) {
    return (
      <main className="mx-auto mt-24 max-w-sm px-4">
        <div className="card">
          <p className="text-sm">{email ? `${email} isn't the owner of this dashboard.` : "You're not signed in."}</p>
          <form action={signOut} className="mt-3"><SubmitButton className="btn">Sign out</SubmitButton></form>
        </div>
      </main>
    );
  }
  // Not awaited: the sync line streams into the nav while the page renders (a page used to wait for it first).
  // A failed read shows a quiet line, and logs.
  const pipeline = pipelineHealth(supabase).catch((e) => { console.error("nav sync line", e instanceof Error ? e.message : e); return { ok: true, unknown: true, label: "Sync status unavailable" }; });
  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      <AppNav pipeline={pipeline} />
      <div className="min-w-0 flex-1">
        <div className="relative mx-auto w-full max-w-6xl px-4 pb-28 pt-6 md:px-8 md:pt-9 lg:pb-20">
          {children}
        </div>
      </div>
    </div>
  );
}

function Loading() {
  return <PageLoading />;
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<Loading />}>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
