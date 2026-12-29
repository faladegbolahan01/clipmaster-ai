// Import a video file from a direct https link the user controls.
// Private and local network addresses are refused (checked at connection time, so DNS tricks fail too).
import fs from 'node:fs';
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { get, update } from '../db.js';
import { localPath } from '../storage.js';
import { config } from '../config.js';
import { ingest } from './ingest.js';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p);
for (const [a, p] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2002::', 16]]) blocked.addSubnet(a, p, 'ipv6');
export const isPublic = ip => net.isIP(ip) !== 0 && !blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');

function lookup(host, options, cb) {
  dns.lookup(host, { all: true }, (err, list) => {
    if (err) return cb(err);
    if (list.some(a => !isPublic(a.address))) return cb(new Error('That address is on a private network.'));
    return options.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}

export function checkUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a full https:// link.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Only web links are supported.');
  if (net.isIP(host) && !isPublic(host)) throw new Error('That address is on a private network.');
  if (/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com)$/.test(host))
    throw new Error('Pages on video platforms cannot be imported. Download your own video from the platform (for YouTube: Studio > Content > Download) and upload the file.');
  return url;
}

function open(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, { lookup, timeout: 30000 }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 4) {
        res.resume();
        try { resolve(open(checkUrl(new URL(res.headers.location, url).href), hops + 1)); } catch (e) { reject(e); }
      } else if (res.statusCode !== 200) { res.resume(); reject(new Error(`The link returned HTTP ${res.statusCode}.`)); }
      else resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('The link timed out.')));
    req.on('error', reject);
  });
}

export async function importVideo(job, { url }, progress) {
  const video = get('SELECT * FROM videos WHERE id=?', job.target);
  if (!video) return;
  progress(0, 'Downloading');
  const res = await open(checkUrl(url));
  const type = res.headers['content-type'] || '';
  if (/text\/|json/.test(type)) { res.destroy(); throw new Error('That link is a web page, not a video file. Use a direct download link.'); }
  const total = Number(res.headers['content-length'] || 0);
  let size = 0;
  const meter = new Transform({
    transform(chunk, _e, cb) {
      size += chunk.length;
      if (size > config.maxUploadBytes) return cb(new Error('The file is larger than the upload limit.'));
      if (total) progress(size / total * 0.4);
      cb(null, chunk);
    }
  });
  await pipeline(res, meter, fs.createWriteStream(localPath(video.key)));
  update('videos', video.id, { size });
  return ingest(job, {}, (p, s) => progress(0.4 + p * 0.6, s));
}
