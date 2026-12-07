import type { Metadata } from "next";
import "./globals.css";
import { SITE_URL } from "@/lib/site";
import { INSTANCE } from "@/lib/instance";
import { BRAND_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: BRAND_NAME,
  description: `Water-quality and sewage monitoring for ${INSTANCE.orgName}`,
  openGraph: {
    siteName: INSTANCE.portalName,
    locale: "en_GB",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en-GB">
      <body>{children}</body>
    </html>
  );
}
