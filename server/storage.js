// Files are processed on local disk. When S3_BUCKET is set (AWS S3, Cloudflare R2, etc.)
// every finished file is also stored there, and is fetched back if the local copy is gone.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { S3Client, GetObjectCommand, DeleteObjectCommand, PutObjectCommand,
  CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from './config.js';

const base = path.join(config.dataDir, 'files');
const s3 = config.s3 && new S3Client({
  region: config.s3.region, endpoint: config.s3.endpoint || undefined, forcePathStyle: config.s3.forcePathStyle,
  credentials: { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED'
});
const PART = 16 * 1024 * 1024;

export function localPath(key) {
  const p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep)) throw new Error('Invalid storage key');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

async function multipart(key, file, size) {
  const Bucket = config.s3.bucket;
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key: key }));
  const fd = await fs.promises.open(file, 'r');
  try {
    const Parts = [];
    for (let offset = 0, n = 1; offset < size; offset += PART, n++) {
      const buf = Buffer.alloc(Math.min(PART, size - offset));
      await fd.read(buf, 0, buf.length, offset);
      const { ETag } = await s3.send(new UploadPartCommand({ Bucket, Key: key, UploadId, PartNumber: n, Body: buf }));
      Parts.push({ ETag, PartNumber: n });
    }
    await s3.send(new CompleteMultipartUploadCommand({ Bucket, Key: key, UploadId, MultipartUpload: { Parts } }));
  } catch (e) {
    await s3.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId })).catch(() => {});
    throw e;
  } finally { await fd.close(); }
}

export const storage = {
  cloud: Boolean(s3),
  async save(key) { // call after writing localPath(key)
    if (!s3) return key;
    const file = localPath(key);
    const { size } = fs.statSync(file);
    if (size > PART) await multipart(key, file, size);
    else await s3.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: fs.readFileSync(file) }));
    return key;
  },
  async ensure(key) { // returns a local path, downloading from cloud if needed
    const file = localPath(key);
    if (fs.existsSync(file)) return file;
    if (!s3) throw new Error('Stored file is missing: ' + key);
    const res = await s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: key }));
    await pipeline(res.Body, fs.createWriteStream(file + '.part'));
    fs.renameSync(file + '.part', file);
    return file;
  },
  async remove(key) {
    if (!key) return;
    fs.rmSync(localPath(key), { force: true });
    if (s3) await s3.send(new DeleteObjectCommand({ Bucket: config.s3.bucket, Key: key })).catch(() => {});
  },
  async send(res, key, downloadName) {
    const file = localPath(key);
    if (fs.existsSync(file)) {
      if (downloadName) res.attachment(downloadName);
      return res.sendFile(file, { dotfiles: 'allow' });
    }
    if (!s3) return res.status(404).json({ error: 'File is missing' });
    const url = await getSignedUrl(s3, new GetObjectCommand({
      Bucket: config.s3.bucket, Key: key,
      ResponseContentDisposition: downloadName ? `attachment; filename="${downloadName.replace(/[^\w .-]/g, '_')}"` : undefined
    }), { expiresIn: 3600 });
    res.redirect(url);
  }
};
