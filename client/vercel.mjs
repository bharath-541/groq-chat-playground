function readBackendOrigin() {
  const value = process.env.BACKEND_ORIGIN?.trim();
  const url = URL.parse(value ?? '');
  if (url?.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set BACKEND_ORIGIN on Vercel to the public HTTPS origin of the Node server.');
  }
  return url.origin;
}

export const config = {
  framework: 'vite',
  buildCommand: 'npm run build',
  outputDirectory: 'dist',
  rewrites: [{ source: '/api/:path*', destination: `${readBackendOrigin()}/api/:path*` }],
};
