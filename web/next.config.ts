import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // The village and DigiListings share one public application.
  async redirects() {
    return [
      { source: "/", destination: "/willowbay/index.html#village", permanent: false },
      { source: "/market/:path*", destination: "/willowbay/index.html#listings", permanent: true },
    ];
  },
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
