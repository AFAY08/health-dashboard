import type { Metadata, Viewport } from "next";
import { Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { PageViews } from "@/components/page-views";

const sans = Plus_Jakarta_Sans({ variable: "--font-sans-face", subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Health Dashboard",
  description: "Daily health, nutrition, sleep and training, analyzed overnight.",
  robots: { index: false, follow: false },
  // Added to the home screen it runs full screen, with the status bar over the app's own color.
  appleWebApp: { capable: true, title: "HealthLog", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#060b26",
  // Content can reach under the notch and home bar; the bars pad themselves with safe-area insets.
  viewportFit: "cover",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full">{children}<PageViews /></body>
    </html>
  );
}
