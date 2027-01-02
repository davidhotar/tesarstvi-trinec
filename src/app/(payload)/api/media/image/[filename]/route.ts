import { GetObjectCommand, NoSuchKey } from '@aws-sdk/client-s3'
import { readFile } from 'fs/promises'
import path from 'path'
import sharp from 'sharp'

import { getS3Client } from '@/utilities/s3Client'

/**
 * Resizes an uploaded photo to `w` pixels as WebP. Like `/api/media/file`, it never touches
 * the database.
 *
 * The URL carries the version of the photo (`v`, its `updatedAt`), so an edited photo gets a
 * new URL and the response can stay in the CDN and in browsers for a year.
 */

const CACHE_CONTROL = 'public, max-age=31536000, s-maxage=31536000, immutable'
const MAX_WIDTH = 1920

type Args = { params: Promise<{ filename: string }> }

const readOriginal = async (filename: string): Promise<Uint8Array | null> => {
  try {
    // Without a bucket (local development) uploads are on disk.
    if (!process.env.S3_BUCKET) {
      return await readFile(path.join(process.cwd(), 'public/media', filename))
    }

    const object = await getS3Client().send(
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: filename }),
    )
    return await object.Body!.transformToByteArray()
  } catch (error) {
    if (error instanceof NoSuchKey || (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function GET(req: Request, { params }: Args): Promise<Response> {
  const { filename } = await params
  const width = Number(new URL(req.url).searchParams.get('w'))

  if (!Number.isInteger(width) || width < 1) return new Response(null, { status: 400 })

  // An encoded slash would let `../` point the request at another bucket or folder.
  if (/[/\\]/.test(filename)) return new Response(null, { status: 404 })

  try {
    const original = await readOriginal(filename)
    if (!original) return new Response(null, { status: 404 })

    const image = await sharp(original)
      .rotate()
      .resize({ width: Math.min(width, MAX_WIDTH), withoutEnlargement: true })
      .webp({ quality: 70 })
      .toBuffer()

    return new Response(new Uint8Array(image), {
      headers: { 'Cache-Control': CACHE_CONTROL, 'Content-Type': 'image/webp' },
    })
  } catch (error) {
    console.error('Resizing media failed', { error, filename })
    return new Response(null, { status: 502 })
  }
}
