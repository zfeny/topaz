import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "org.topazledger.app",
  appName: "Topaz",
  webDir: "web/dist-mobile",
  server: {
    // Secure origin so Web Crypto (AES-256-GCM / PBKDF2) works natively inside WebView
    androidScheme: "https",
  },
  android: {
    allowMixedContent: true,
    backgroundColor: "#f6f6f0",
  },
  plugins: {
    // Keep global fetch unpatched so sql-wasm-browser.wasm loads via WebView cleanly;
    // WebDAV and self-hosted server calls invoke CapacitorHttp.request() explicitly to bypass CORS.
    CapacitorHttp: {
      enabled: false,
    },
    SystemBars: {
      insetsHandling: "css",
      initialViewportFitValueHint: "cover",
      style: "LIGHT",
    },
  },
};

export default config;
