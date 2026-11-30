import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  // Docker image (apps/dashboard/Dockerfile): self-contained server in .next/standalone
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  async rewrites() {
    return [
      {
        source: '/v1/:path*',
        destination: `${process.env.API_BASE_URL || 'http://localhost:3000'}/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
