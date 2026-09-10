import type { Payload } from 'payload'

import config from '@payload-config'
import path from 'path'
import { createPayloadRequest, getPayload } from 'payload'
import { fileURLToPath } from 'url'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import purgeHandler from '../src/endpoints/purge.js'
import purge from '../src/purge.js'
import { getPluginConfig, setPluginConfig } from '../src/store.js'
import { devUser } from './helpers/credentials.js'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)
const fixtureImagePath = path.resolve(dirname, 'fixtures/test-image.png')

let payload: Payload
let authToken: string

beforeAll(async () => {
  payload = await getPayload({ config })

  const { token } = await payload.login({
    collection: 'users',
    data: devUser,
  })
  authToken = token as string

  // The dev config's plugin instance is loaded from the built package (a
  // separate module instance from the one imported directly below), so it
  // populates its own copy of the store. Seed this test's copy explicitly.
  setPluginConfig({ collections: ['media'] })
})

afterAll(async () => {
  await payload.destroy()
})

afterEach(async () => {
  await clearCollection('posts')
  await clearCollection('media')
  await payload.updateGlobal({ slug: 'site-settings', data: { logo: null } })
})

async function clearCollection(collection: 'media' | 'posts') {
  const { docs } = await payload.find({ collection, depth: 0, limit: 100 })

  for (const doc of docs) {
    await payload.delete({ id: doc.id, collection, overrideAccess: true })
  }
}

async function createMedia() {
  return payload.create({
    collection: 'media',
    data: {},
    filePath: fixtureImagePath,
  })
}

function authenticatedRequest(url: string) {
  return new Request(`http://localhost:3000${url}`, {
    headers: { Authorization: `JWT ${authToken}` },
    method: 'POST',
  })
}

// purge() deletes with overrideAccess: false, so it needs an authenticated req to pass default collection access checks.
async function createAuthenticatedPayloadRequest(url = '/api/media/purge') {
  return createPayloadRequest({ config, request: authenticatedRequest(url) })
}

describe('payload-purge plugin', () => {
  describe('purge() core logic', () => {
    test('CRIT: deletes documents unused elsewhere and keeps documents referenced by another collection', async () => {
      const used = await createMedia()
      const unused = await createMedia()

      await payload.create({
        collection: 'posts',
        data: { featuredImage: used.id },
      })

      const req = await createAuthenticatedPayloadRequest()
      const result = await purge(payload, 'media', req)

      expect(result.deletedCount).toBe(1)
      expect(result.unusedIds).toEqual([unused.id])

      const stillExists = await payload.findByID({ id: used.id, collection: 'media' })
      expect(stillExists.id).toBe(used.id)

      await expect(payload.findByID({ id: unused.id, collection: 'media' })).rejects.toThrow()
    })

    test('CRIT: keeps documents referenced by a global', async () => {
      const used = await createMedia()
      const unused = await createMedia()

      await payload.updateGlobal({
        slug: 'site-settings',
        data: { logo: used.id },
      })

      const req = await createAuthenticatedPayloadRequest()
      const result = await purge(payload, 'media', req)

      expect(result.deletedCount).toBe(1)
      expect(result.unusedIds).toEqual([unused.id])
    })

    test('CRIT: rejects purging a collection not enabled in the plugin config', async () => {
      await expect(purge(payload, 'posts')).rejects.toThrow('not allowed to be purged')
    })

    test('calls beforePurge and afterPurge hooks with the expected arguments', async () => {
      const original = getPluginConfig()
      const beforePurge = vi.fn()
      const afterPurge = vi.fn()

      setPluginConfig({ ...original, afterPurge, beforePurge })

      try {
        const unused = await createMedia()
        const req = await createAuthenticatedPayloadRequest()

        await purge(payload, 'media', req)

        expect(beforePurge).toHaveBeenCalledWith(
          expect.objectContaining({ collectionSlug: 'media' }),
        )
        expect(afterPurge).toHaveBeenCalledWith(
          expect.objectContaining({
            collectionSlug: 'media',
            deletedCount: 1,
            unusedIds: [unused.id],
          }),
        )
      } finally {
        setPluginConfig(original)
      }
    })
  })

  describe('purge endpoint', () => {
    test('CRIT: rejects unauthenticated requests with 401', async () => {
      const request = new Request('http://localhost:3000/api/media/purge', { method: 'POST' })
      const payloadRequest = await createPayloadRequest({ config, request })

      const response = await purgeHandler(payloadRequest, 'media')

      expect(response.status).toBe(401)
    })

    test('CRIT: rejects requests denied by a custom access function with 403', async () => {
      const original = getPluginConfig()
      setPluginConfig({ ...original, access: () => false })

      try {
        const request = authenticatedRequest('/api/media/purge')
        const payloadRequest = await createPayloadRequest({ config, request })

        const response = await purgeHandler(payloadRequest, 'media')

        expect(response.status).toBe(403)
      } finally {
        setPluginConfig(original)
      }
    })

    test('CRIT: purges unused documents for an authorized request', async () => {
      const unused = await createMedia()

      const request = authenticatedRequest('/api/media/purge')
      const payloadRequest = await createPayloadRequest({ config, request })

      const response = await purgeHandler(payloadRequest, 'media')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.deletedCount).toBe(1)
      expect(data.unusedIds).toEqual([unused.id])
    })

    // Relies on the previous test having just consumed the rate-limit window for this user.
    test('CRIT: rate limits repeated purge requests from the same user', async () => {
      const request = authenticatedRequest('/api/media/purge')
      const payloadRequest = await createPayloadRequest({ config, request })

      const response = await purgeHandler(payloadRequest, 'media')

      expect(response.status).toBe(429)
    })
  })
})
