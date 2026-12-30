import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'

/**
 * Serves uploaded media straight from S3/R2, without initialising Payload.
 *
 * Payload's own handler (the `[...slug]` catch-all) connects to Postgres for every
 * file. That kept the database awake until its monthly compute allowance ran out,
 * and then took every photo on the site down with it. Media is publicly readable
 * (`read: anyone`), so there is no access rule to look up in the database.
 */

// Always revalidate: editors crop, replace and delete files under the same name, and
// Payload reads the original back from this URL before it crops again, so a cached copy
// could overwrite the edited photo. `next/image` caches what the pages show.
const CACHE_CONTROL = 'public, max-age=0, must-revalidate'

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
    // The SDK's checksum stream throws an uncaught exception when a visitor leaves mid-download.
    responseChecksumValidation: 'WHEN_REQUIRED',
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
    const input = {
      Bucket: process.env.S3_BUCKET,
      Key: filename,
      Range: req.headers.get('range') ?? undefined,
      IfNoneMatch: req.headers.get('if-none-match') ?? undefined,
    }
    const options = { abortSignal: req.signal }

    // Next.js also routes HEAD here. An unread body would hold its S3 connection open.
    const object =
      req.method === 'HEAD'
        ? { ...(await getClient().send(new HeadObjectCommand(input), options)), Body: undefined }
        : await getClient().send(new GetObjectCommand(input), options)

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

    return new Response(object.Body?.transformToWebStream() ?? null, {
      headers,
      status: object.ContentRange ? 206 : 200,
    })
  } catch (error) {
    // The visitor left before S3 answered.
    if (req.signal.aborted) return new Response(null, { status: 499 })

    const status = error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined
    if (status === 304) {
      return new Response(null, { headers: { 'Cache-Control': CACHE_CONTROL }, status })
    }
    if (status === 404 || status === 416) return new Response(null, { status })

    console.error('Reading media from S3 failed', { error, filename })
    return new Response(null, { status: 502 })
  }
}
