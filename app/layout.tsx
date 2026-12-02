import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { Providers } from "@/components/providers";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const TITLE = "Renthub Map — Chiang Mai rentals on one map";
const DESCRIPTION =
  "Every Chiang Mai daily, monthly and short-contract rental — apartments, hotels, condos and houses — from renthub.in.th and propertyhub.in.th on one map, with photos, prices, contacts, filters and favorites.";

export const metadata: Metadata = {
  metadataBase: new URL("https://renthub-thai-map.vercel.app"),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "Renthub Map",
  openGraph: {
    type: "website",
    siteName: "Renthub Map",
    title: TITLE,
    description: DESCRIPTION,
    locale: "en_US",
  },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <NuqsAdapter>
          <Providers>
            <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
          </Providers>
        </NuqsAdapter>
      </body>
    </html>
  );
}
