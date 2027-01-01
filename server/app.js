import path from 'node:path';
import express from 'express';
import { config, ROOT } from './config.js';
import { authRouter, requireUser } from './auth.js';
import { register, startWorker } from './jobs.js';
import { router as videos } from './routes/videos.js';
import { router as studio, jobs } from './routes/studio.js';
import { ingest, ingestFailed } from './services/ingest.js';
import { analyze } from './services/analyze.js';
import { summarise } from './services/summary.js';
import { importVideo } from './services/importer.js';
import { uploadJob, uploadFailed } from './services/youtube.js';

register('ingest', ingest, ingestFailed);
register('import', importVideo, ingestFailed);
register('analyze', analyze);
register('summary', summarise);
register('transcribe', jobs.transcribe);
register('preview', jobs.preview);
register('export', jobs.export);
register('youtube', uploadJob, uploadFailed);

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': `default-src 'self'; img-src 'self' blob: data: https:; media-src 'self' blob: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'`
    });
    // Cross-site pages cannot set this header without a CORS preflight, which we never allow.
    if (req.path.startsWith('/api') && !['GET', 'HEAD'].includes(req.method) && req.get('x-requested-with') !== 'clipmaster')
      return res.status(403).json({ error: 'Request blocked' });
    next();
  });
  app.use(express.json({ limit: '3mb' }));
  app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
  app.use('/api/auth', authRouter);
  app.use('/api', requireUser, videos, studio);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(express.static(path.join(ROOT, 'public')));
  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    // Errors from AI providers and FFmpeg are worth showing to the user; internal crashes are not.
    const message = err.expose || status < 500 || /AI provider|provider is configured|language model|Cloudflare|ffmpeg|ffprobe/i.test(err.message)
      ? err.message : 'Something went wrong on the server';
    if (status >= 500) console.error(err);
    if (!res.headersSent) res.status(status).json({ error: message });
  });
  return app;
}
export { startWorker, config };
