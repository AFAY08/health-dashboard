import { PageLoading } from "@/components/page-loading";

/**
 * Shown the instant a link is tapped, inside the nav, while the page's data loads. It also lets
 * Next.js prefetch every page up to here, so tapping a tab never waits on the server to react.
 */
export default function Loading() {
  return <PageLoading />;
}
