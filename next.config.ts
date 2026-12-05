import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  outputFileTracingIncludes: {
    '/api/**': ['./supabase/migrations/**/*', './src/data/generated/**/*'],
  },
};

export default nextConfig;
