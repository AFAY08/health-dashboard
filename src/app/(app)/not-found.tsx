import Link from "next/link";

/** Shown for notFound() inside the dashboard (e.g. /day/not-a-date). Same message as Next's default. */
export default function NotFound() {
  return (
    <main className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 text-center">
      <div className="text-5xl font-extrabold tracking-tight text-ink-3">404</div>
      <p className="text-ink-2">This page could not be found.</p>
      <Link href="/" className="btn">Back to Overview</Link>
    </main>
  );
}
