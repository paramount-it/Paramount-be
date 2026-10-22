import type { UploadApiResponse } from 'cloudinary';
import { cloudinary, cloudinaryEnabled } from '../../config/cloudinary.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../core/http/ApiError.js';
import { nextCode } from '../../core/db/counter.js';
import { sniffFileType } from '../../core/security/fileTypes.js';
import type { Ctx } from '../../core/crud/register.js';
import { can } from '../rbac/rbac.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { Asset } from './asset.model.js';

const SIGNED_URL_TTL_SEC = 600;
const safeName = (n: string) => n.replace(/[^\w.\- ]+/g, '_').slice(0, 120);

function streamUpload(buf: Buffer, options: Record<string, unknown>): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, res) => (err || !res ? reject(err ?? new Error('Upload failed')) : resolve(res)));
    stream.end(buf);
  });
}

export async function uploadAsset(file: Express.Multer.File | undefined, opts: { module: string; visibility: 'public' | 'private' }, ctx: Ctx) {
  if (!cloudinaryEnabled) throw ApiError.unavailable('File storage is not configured');
  if (!file) throw ApiError.badRequest('Attach a file in the "file" field');
  const type = sniffFileType(file.buffer);
  if (!type) throw new ApiError(415, 'UNSUPPORTED_FILE', 'Only JPG, PNG, WEBP, GIF, PDF, DOCX and XLSX files are allowed');
  if (opts.visibility === 'public' && type.kind !== 'image') throw ApiError.badRequest('Only images can be public');

  const isPrivate = opts.visibility === 'private';
  const res = await streamUpload(file.buffer, {
    folder: `${env.CLOUDINARY_FOLDER}/${opts.module}`,
    resource_type: type.kind === 'image' ? 'image' : 'raw',
    type: isPrivate ? 'authenticated' : 'upload',
    unique_filename: true,
    use_filename: false,
    overwrite: false,
    ...(type.kind === 'document' ? { format: type.ext } : {}),
  });
  const asset = await Asset.create({
    code: await nextCode('AST', undefined, 6), publicId: res.public_id, resourceType: type.kind === 'image' ? 'image' : 'raw',
    deliveryType: isPrivate ? 'authenticated' : 'upload', visibility: opts.visibility, url: isPrivate ? undefined : res.secure_url,
    format: type.ext, mime: type.mime, bytes: res.bytes, width: res.width, height: res.height,
    originalName: safeName(file.originalname), module: opts.module, ownerId: ctx.user?.id, createdBy: ctx.user?.id,
  });
  await recordAudit({ user: ctx.user, module: opts.module, action: 'Uploaded file', entity: asset.code, detail: asset.originalName ?? undefined, ip: ctx.ip, requestId: ctx.requestId });
  return present(asset.toObject());
}

function present(a: Record<string, any>) {
  return { id: a.code, name: a.originalName, mime: a.mime, bytes: a.bytes, width: a.width, height: a.height, module: a.module, visibility: a.visibility, url: a.url };
}

async function canAccess(a: Record<string, any>, ctx: Ctx, action: 'view' | 'delete') {
  if (a.visibility === 'public' && action === 'view') return true;
  if (a.ownerId && a.ownerId === ctx.user?.id) return true;
  return can(ctx.user, a.module, action);
}

/** Private files are only ever handed out as short-lived signed URLs; `download` makes the browser save instead of display. */
export async function getAsset(code: string, ctx: Ctx, opts: { download?: boolean } = {}) {
  const a = await Asset.findOne({ code, deletedAt: null }).lean();
  if (!a || !(await canAccess(a, ctx, 'view'))) throw ApiError.notFound('File not found');
  if (a.visibility === 'public') return present(a);
  const expiresAt = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SEC;
  const url = cloudinary.utils.private_download_url(a.publicId, a.format ?? '', {
    resource_type: a.resourceType, type: 'authenticated', expires_at: expiresAt, attachment: Boolean(opts.download),
  });
  return { ...present(a), url, expiresAt: new Date(expiresAt * 1000).toISOString() };
}

export async function deleteAsset(code: string, ctx: Ctx) {
  const a = await Asset.findOne({ code, deletedAt: null });
  if (!a || !(await canAccess(a, ctx, 'delete'))) throw ApiError.notFound('File not found');
  if (cloudinaryEnabled) await cloudinary.uploader.destroy(a.publicId, { resource_type: a.resourceType, type: a.deliveryType, invalidate: true });
  a.deletedAt = new Date();
  await a.save();
  await recordAudit({ user: ctx.user, module: a.module ?? 'documents', action: 'Deleted file', entity: code, ip: ctx.ip, requestId: ctx.requestId });
}
