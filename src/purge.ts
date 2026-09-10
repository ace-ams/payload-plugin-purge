import type { BasePayload, PayloadRequest } from 'payload'

import { getPluginConfig } from './store.js'

/**
 * Async generator that yields every document in a collection using batched
 * pagination so that very large collections never have to be loaded into
 * memory all at once.
 */
async function* pageDocs(
  payload: BasePayload,
  collection: string,
  pageSize = 100,
): AsyncGenerator<{ id: number | string }> {
  let page = 1

  while (true) {
    const result = await payload.find({
      collection: collection as never,
      depth: 0,
      limit: pageSize,
      overrideAccess: true,
      page,
    })

    for (const doc of result.docs) {
      yield doc as { id: number | string }
    }

    if (!result.hasNextPage) {
      break
    }

    page++
  }
}

type UnusedId = number | string
type PurgeResult = {
  deletedCount: number
  unusedIds: UnusedId[]
}

export default async function purge(
  payload: BasePayload,
  collectionSlug: string,
  req?: PayloadRequest,
): Promise<PurgeResult> {
  const pluginOptions = getPluginConfig()

  // 0. check if collectionSlug is allowed
  if (pluginOptions.collections && !pluginOptions.collections.includes(collectionSlug)) {
    throw new Error(`Collection "${collectionSlug}" is not allowed to be purged.`)
  }

  // 1. beforePurge hook
  if (pluginOptions.beforePurge) {
    await pluginOptions.beforePurge({ collectionSlug, payload, req })
  }

  try {
    // 2. Fetch all document IDs in the target collection (batched)
    const allIds: UnusedId[] = []

    for await (const doc of pageDocs(payload, collectionSlug)) {
      allIds.push(doc.id)
    }

    if (allIds.length === 0) {
      return {
        deletedCount: 0,
        unusedIds: [],
      }
    }

    const usedIds = new Set<UnusedId>()

    // 3. Scan every other collection for references to these IDs (batched per page)
    for (const collection of payload.config.collections) {
      if (collection.slug === collectionSlug) {
        continue
      }

      // Early-exit: all IDs are already known to be in use
      if (usedIds.size === allIds.length) {
        break
      }

      for await (const doc of pageDocs(payload, collection.slug)) {
        const serialised = JSON.stringify([doc])

        for (const id of allIds) {
          if (serialised.includes(`"${id}"`)) {
            usedIds.add(id)
          }
        }
      }
    }

    // 4. Scan every global for references (globals are not typically large)
    const globals = payload.config.globals ?? []

    for (const global of globals) {
      let item: null | Record<string, unknown> = null

      try {
        item = await payload.findGlobal({
          slug: global.slug,
          depth: 0,
        })
      } catch {
        // Global may not have been initialised yet — skip gracefully
        continue
      }

      if (item) {
        const serialised = JSON.stringify(item)

        for (const id of allIds) {
          if (serialised.includes(`"${id}"`)) {
            usedIds.add(id)
          }
        }
      }
    }

    const unusedIds = allIds.filter((id) => !usedIds.has(id))

    // 5. Delete unused documents (respects collection access control)
    for (const id of unusedIds) {
      await payload.delete({
        id: id as string,
        collection: collectionSlug as never,
        overrideAccess: false,
        req,
      })
    }

    // 6. afterPurge hook
    if (pluginOptions.afterPurge) {
      await pluginOptions.afterPurge({
        collectionSlug,
        deletedCount: unusedIds.length,
        payload,
        unusedIds,
      })
    }

    return {
      deletedCount: unusedIds.length,
      unusedIds,
    }
  } catch (err) {
    payload.logger.error({ err }, '[payload-purge] Purge failed')
    throw new Error(`Failed to purge collection "${collectionSlug}"`)
  }
}
