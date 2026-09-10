import type { PayloadRequest } from 'payload'

import purge from 'src/purge.js'

import type { PayloadPurgeConfig } from '../index.js'

const RATE_LIMIT_MS = 30_000
const lastPurgeTime = new Map<string, number>()

export default async function purgeHandler(
  req: PayloadRequest,
  collectionSlug: string,
  pluginOptions: PayloadPurgeConfig,
): Promise<Response> {
  const { payload } = req

  // 1. Authentication check — only logged-in users may purge
  if (!req.user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // 2. In-memory rate limiting (per authenticated user)
  const userId = String(req.user.id)
  const now = Date.now()
  const last = lastPurgeTime.get(userId)

  if (last !== undefined && now - last < RATE_LIMIT_MS) {
    const secondsRemaining = Math.ceil((RATE_LIMIT_MS - (now - last)) / 1000)
    return Response.json(
      {
        error: `Rate limit exceeded. Please wait ${secondsRemaining} second(s) before purging again.`,
      },
      { status: 429 },
    )
  }

  // 3. Custom access check
  if (pluginOptions.access) {
    const allowed = await pluginOptions.access(req)
    if (!allowed) {
      return Response.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  // Record timestamp now that all pre-flight checks have passed
  lastPurgeTime.set(userId, Date.now())

  try {
    const response = await purge(payload, collectionSlug, pluginOptions, req)

    if (response.deletedCount > 0) {
      return Response.json({
        ...response,
        message: `Purged ${response.deletedCount} unused document(s) from "${collectionSlug}".`,
      })
    } else {
      return Response.json({
        ...response,
        message: `No unused documents found in "${collectionSlug}".`,
      })
    }
  } catch (err) {
    payload.logger.error({ err }, '[payload-purge] Purge failed')
    return Response.json(
      { error: `Failed to purge collection "${collectionSlug}"` },
      { status: 500 },
    )
  }
}
