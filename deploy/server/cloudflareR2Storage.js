/**
 * Cloudflare R2 存储适配器（S3 兼容协议）
 * 对齐 LocalR2Storage 的方法集，供 Node 部署把内置 R2 渠道指向真正的 Cloudflare R2
 */

import { Readable } from 'stream';
import { randomUUID } from 'crypto';
import {
    S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand,
    CopyObjectCommand, CreateMultipartUploadCommand, UploadPartCommand,
    CompleteMultipartUploadCommand, AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';

async function toBuffer(value) {
    if (Buffer.isBuffer(value)) return value;
    if (value instanceof ArrayBuffer) return Buffer.from(value);
    if (value instanceof Uint8Array) return Buffer.from(value);
    if (typeof Blob !== 'undefined' && value instanceof Blob) return Buffer.from(await value.arrayBuffer());
    if (value instanceof ReadableStream) {
        const reader = value.getReader();
        const chunks = [];
        while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
    }
    return Buffer.from(String(value), 'utf-8');
}

export class CloudflareR2Storage {
    constructor(channel) {
        this.channel = channel;
        this.bucket = channel.bucketName;
        this.client = new S3Client({
            region: channel.region || 'auto',
            endpoint: channel.endpoint,
            forcePathStyle: true,
            credentials: {
                accessKeyId: channel.accessKeyId,
                secretAccessKey: channel.secretAccessKey,
            },
        });
    }

    async head(key) {
        try {
            const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
            return {
                size: result.ContentLength,
                httpMetadata: { contentType: result.ContentType },
                writeHttpMetadata(headers) {
                    if (result.ContentType) headers.set('content-type', result.ContentType);
                },
            };
        } catch (error) {
            if (error.$metadata?.httpStatusCode === 404) return null;
            throw error;
        }
    }

    async get(key, options) {
        const input = { Bucket: this.bucket, Key: key };
        if (options?.range) {
            const offset = options.range.offset || 0;
            const length = options.range.length;
            input.Range = length ? `bytes=${offset}-${offset + length - 1}` : `bytes=${offset}-`;
        }
        try {
            const result = await this.client.send(new GetObjectCommand(input));
            const body = result.Body?.transformToWebStream?.() ?? Readable.toWeb(result.Body);
            return {
                size: result.ContentLength,
                httpMetadata: { contentType: result.ContentType },
                writeHttpMetadata(headers) {
                    if (result.ContentType) headers.set('content-type', result.ContentType);
                },
                body,
                range: options?.range ? { offset: options.range.offset || 0, length: result.ContentLength } : undefined,
            };
        } catch (error) {
            if (error.$metadata?.httpStatusCode === 404) return null;
            throw error;
        }
    }

    async put(key, value, options) {
        const body = await toBuffer(value);
        await this.client.send(new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: body,
            ContentType: options?.httpMetadata?.contentType,
        }));
    }

    async copyIfAbsent(source, destination) {
        try {
            // S3 CopyObject 会直接覆盖同名对象，先确认目标不存在以保持"仅复制一次"语义
            await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: destination }));
            return false;
        } catch (error) {
            if (error.$metadata?.httpStatusCode !== 404) throw error;
        }
        try {
            await this.client.send(new CopyObjectCommand({
                Bucket: this.bucket,
                Key: destination,
                CopySource: `/${this.bucket}/${source.split('/').map(encodeURIComponent).join('/')}`,
                MetadataDirective: 'COPY',
            }));
            return true;
        } catch (error) {
            if (error.$metadata?.httpStatusCode === 404) return false; // 源对象不存在
            throw error;
        }
    }

    async delete(key) {
        await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    }

    async createMultipartUpload(key, options) {
        const result = await this.client.send(new CreateMultipartUploadCommand({
            Bucket: this.bucket,
            Key: key,
            ContentType: options?.httpMetadata?.contentType,
        }));
        return { uploadId: result.UploadId, key, ...this._multipartMethods(key, result.UploadId) };
    }

    resumeMultipartUpload(key, uploadId) {
        return { uploadId, key, ...this._multipartMethods(key, uploadId) };
    }

    _multipartMethods(key, uploadId) {
        const client = this.client;
        const bucket = this.bucket;
        return {
            async uploadPart(partNumber, data) {
                const result = await client.send(new UploadPartCommand({
                    Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber,
                    Body: await toBuffer(data),
                }));
                return { etag: result.ETag, partNumber };
            },
            async complete(parts) {
                await client.send(new CompleteMultipartUploadCommand({
                    Bucket: bucket, Key: key, UploadId: uploadId,
                    MultipartUpload: {
                        Parts: parts.map(part => ({ PartNumber: part.partNumber, ETag: part.etag })),
                    },
                }));
            },
            async abort() {
                await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
            },
        };
    }
}
