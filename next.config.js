/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverComponentsExternalPackages: ['@prisma/client', 'rss-parser', 'xml2js'],
  },
};

module.exports = nextConfig;
