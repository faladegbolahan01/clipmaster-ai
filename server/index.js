import { createApp, startWorker, config } from './app.js';
import { exec } from './media/ffmpeg.js';

for (const [cmd, args] of [['ffmpeg', ['-version']], ['ffprobe', ['-version']], [config.python, ['-c', 'import cv2']]]) {
  try { await exec(cmd, args); }
  catch (e) { console.warn(`WARNING: ${cmd} check failed (${e.message.slice(0, 120)}). See README.`); }
}
const server = createApp().listen(config.port, () => {
  console.log(`CLIPMASTER AI running at ${config.baseUrl}`);
  startWorker();
});
server.requestTimeout = 0; // large uploads and downloads on slow connections
