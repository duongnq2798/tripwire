import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Static archive (19 Dec 2026): the agent stopped; the site is plain files, no functions, no ISR.
  output: "export",
  images: { unoptimized: true },
  // No Cache Components: everything is rendered once at build time.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
