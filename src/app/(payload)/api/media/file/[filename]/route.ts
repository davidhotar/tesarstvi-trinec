import { GetObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3'

/**
 * Serves uploaded media straight from S3/R2, without initialising Payload.
 *
 * Payload's own handler (the `[...slug]` catch-all) connects to Postgres for every
 * file. That kept the database awake until its monthly compute allowance ran out,
 * and then took every photo on the site down with it. Media is publicly readable
 * (`read: anyone`), so there is no access rule to look up in the database.
 */

// A new deployment purges the CDN cache; the limits only matter between deployments,
// when an editor re-crops an image under the same filename.
const CACHE_CONTROL = 'public, max-age=86400, s-maxage=2592000'

type Args = { params: Promise<{ filename: string }> }

let client: S3Client | undefined

const getClient = () =>
  (client ??= new S3Client({
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION || 'auto',
    forcePathStyle: true,
  }))

export async function GET(req: Request, { params }: Args): Promise<Response> {
  const { filename } = await params

  // Without a bucket (local development) Payload serves files from disk.
  if (!process.env.S3_BUCKET) {
    const [{ REST_GET }, { default: config }] = await Promise.all([
      import('@payloadcms/next/routes'),
      import('@payload-config'),
    ])
    return REST_GET(config)(req, {
      params: Promise.resolve({ slug: ['media', 'file', filename] }),
    })
  }

  // An encoded slash would let `../` point the S3 request at another bucket.
  if (/[/\\]/.test(filename)) return new Response(null, { status: 404 })

  try {
    const object = await getClient().send(
      new GetObjectCommand({
        Bucket: process.env.S3_BUCKET,
        Key: filename,
        Range: req.headers.get('range') ?? undefined,
        IfNoneMatch: req.headers.get('if-none-match') ?? undefined,
      }),
      { abortSignal: req.signal },
    )

    const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Cache-Control': CACHE_CONTROL })
    if (object.ContentType) headers.set('Content-Type', object.ContentType)
    if (object.ContentLength !== undefined) {
      headers.set('Content-Length', String(object.ContentLength))
    }
    if (object.ContentRange) headers.set('Content-Range', object.ContentRange)
    if (object.ETag) headers.set('ETag', object.ETag)
    // Same protection as Payload's handler: an uploaded SVG must not run scripts.
    if (object.ContentType === 'image/svg+xml') {
      headers.set('Content-Security-Policy', "script-src 'none'")
    }

    return new Response(object.Body!.transformToWebStream(), {
      headers,
      status: object.ContentRange ? 206 : 200,
    })
  } catch (error) {
    const status = error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined
    if (status === 304) {
      return new Response(null, { headers: { 'Cache-Control': CACHE_CONTROL }, status })
    }
    if (status === 404 || status === 416) return new Response(null, { status })

    console.error('Reading media from S3 failed', { error, filename })
    return new Response(null, { status: 502 })
  }
}
