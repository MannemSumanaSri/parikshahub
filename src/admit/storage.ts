import { S3Client, PutObjectCommand, GetObjectCommand, CreateBucketCommand } from '@aws-sdk/client-s3';

export type Storage = { put(key: string, body: Buffer): Promise<void>; get(key: string): Promise<Buffer> };

export async function s3Storage(endpoint: string, bucket = 'admit-cards'): Promise<Storage> {
  const s3 = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: {
    accessKeyId: process.env.S3_KEY ?? 'local', secretAccessKey: process.env.S3_SECRET ?? 'local' } });
  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (e) {
    if (!['BucketAlreadyExists', 'BucketAlreadyOwnedByYou'].includes((e as Error).name)) throw e;
  }
  return {
    async put(Key, Body) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body, ContentType: 'application/pdf' }));
    },
    async get(Key) {
      const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    },
  };
}
