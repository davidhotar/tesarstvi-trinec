import { S3Client } from '@aws-sdk/client-s3'

let client: S3Client | undefined

export const getS3Client = () =>
  (client ??= new S3Client({
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION || 'auto',
    forcePathStyle: true,
    // The SDK's checksum stream throws an uncaught exception when a visitor leaves mid-download.
    responseChecksumValidation: 'WHEN_REQUIRED',
  }))
