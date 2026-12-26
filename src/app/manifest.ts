import type { MetadataRoute } from "next";

/** "Add to Home Screen" opens the dashboard full screen, like an app, in the app's own colors. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "HealthLog",
    short_name: "HealthLog",
    description: "Daily health, training and the morning coach.",
    start_url: "/",
    display: "standalone",
    background_color: "#060b26",
    theme_color: "#060b26",
    icons: [
      { src: "/icon", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
