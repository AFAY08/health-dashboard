"use client";
import { Analytics } from "@vercel/analytics/next";

/**
 * Vercel Web Analytics, page views only (refine 2, Part 7, ADR-064): no custom events. The query string and
 * hash are dropped before sending, so a search term or a filter never leaves the app; paths only.
 */
export const pathOnly = (url: string) => url.split(/[?#]/)[0];
export function PageViews() {
  return <Analytics beforeSend={(e) => ({ ...e, url: pathOnly(e.url) })} />;
}
