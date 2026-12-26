import { createClient } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { signInError } from "@/lib/auth/callback";
import { userClient } from "@/lib/supabase/server";
import { SubmitButton } from "@/components/submit-button";

/**
 * Sends the sign-in email. The link uses the implicit flow on purpose (ADR-025): the session comes
 * back in the link itself, so it works in whatever browser the email app opens, unlike a PKCE link,
 * which needs a code verifier stored in the browser that asked ("PKCE code verifier not found").
 */
async function sendLink(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "").trim();
  if (!email) redirect("/login?error=Enter%20your%20email");
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: true },
  });
  if (error) redirect(`/login?error=${encodeURIComponent(signInError(error.message))}`);
  redirect(`/login?sent=1&email=${encodeURIComponent(email)}`);
}

/** The 6-digit code from the same email: signs in right here, in this browser or home-screen app. */
async function verifyCode(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "").trim();
  const token = String(formData.get("code") ?? "").replace(/\s/g, "");
  const back = `/login?sent=1&email=${encodeURIComponent(email)}`;
  if (!email || !/^\d{6,10}$/.test(token)) redirect(`${back}&error=${encodeURIComponent("Type the code from the email (digits only).")}`);
  const supabase = await userClient();
  const { error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (error) redirect(`${back}&error=${encodeURIComponent(signInError(error.message))}`);
  redirect("/");
}

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4">
      <Suspense fallback={<div className="card text-sm">Loading…</div>}>
        <LoginCard searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function LoginCard({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const sp = await searchParams;
  return (
      <div className="card card-glow !p-7">
        <div className="mb-5 grid h-10 w-10 place-items-center rounded-xl bg-[image:var(--accent-grad)] text-lg text-white">♥</div>
        <h1 className="text-xl font-semibold tracking-tight">Health Dashboard</h1>
        <p className="mt-1 text-sm text-ink-2">Sign in with a link sent to your email.</p>
        {sp.sent ? (
          <>
            <p className="mt-4 text-sm">Check your email: tap the link (any browser works), or type the code from it here.</p>
            <form action={verifyCode} className="mt-3 flex gap-2">
              <input type="hidden" name="email" value={typeof sp.email === "string" ? sp.email : ""} />
              <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" placeholder="Code" aria-label="Code from the email"
                className="input min-w-0 flex-1 text-base tracking-widest" />
              <SubmitButton className="btn btn-primary">Sign in</SubmitButton>
            </form>
            <a className="mt-3 inline-block text-xs text-ink-2 underline" href="/login">Send a new link</a>
          </>
        ) : (
          <form action={sendLink} className="mt-4 flex flex-col gap-3">
            <input name="email" type="email" required autoComplete="email" placeholder="you@example.com" className="input" />
            <SubmitButton className="btn btn-primary">Send link</SubmitButton>
          </form>
        )}
        {sp.error ? <p className="mt-3 text-sm chip chip-bad">{String(sp.error)}</p> : null}
      </div>
  );
}
