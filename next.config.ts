import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['ssh2'],
  experimental: {
    // Voice-note uploads: /api/transcribe bodies were silently truncated at the
    // default 10MB proxy body buffer — a 20-min recording died as "Invalid form
    // data" (Michael's S-26 walkthrough, 2026-12-04). Raise to 30MB.
    proxyClientMaxBodySize: '30mb',
  },
};

export default nextConfig;
