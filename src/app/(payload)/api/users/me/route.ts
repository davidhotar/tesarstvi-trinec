import config from '@payload-config'
import { REST_GET } from '@payloadcms/next/routes'
import { cookies } from 'next/headers'

const payloadGet = REST_GET(config)

/**
 * The admin bar asks for the current user on every page view. Visitors have no session,
 * so answer them here instead of waking the database for each one.
 */
export async function GET(req: Request): Promise<Response> {
  const hasCredentials =
    (await cookies()).has('payload-token') || req.headers.has('authorization')

  if (!hasCredentials) return Response.json({ user: null })

  return payloadGet(req, { params: Promise.resolve({ slug: ['users', 'me'] }) })
}
