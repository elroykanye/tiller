import type { NextConfig } from 'next';
const shared: NextConfig = {
  agentRules: false,
  devIndicators: false,
};
const config: NextConfig = process.env.TILLER_DESKTOP_EXPORT === '1' ? {
  ...shared,
  output: 'export',
  generateBuildId: async () => process.env.TILLER_BUILD_ID || null,
} : {
  ...shared,
  async rewrites() { return [{ source: '/api/:path*', destination: 'http://127.0.0.1:8791/api/:path*' }]; },
};
export default config;
