import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Transpile the workspace packages (they ship TS-built ESM).
  transpilePackages: ['@voice-ptt/protocol', '@voice-ptt/audio'],
  // Needed for `next build` standalone Docker image.
  output: 'standalone',
  reactStrictMode: true,
};

export default nextConfig;
