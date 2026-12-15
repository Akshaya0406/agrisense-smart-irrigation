import "./globals.css";
import PWARegister from "./PWARegister";

export const metadata = {
  title: "AgriSense | Smart Irrigation",
  description: "AI-powered smart irrigation and field monitoring",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg"
  }
};

export const viewport = {
  themeColor: "#52796f",
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body><PWARegister />{children}</body>
    </html>
  );
}
