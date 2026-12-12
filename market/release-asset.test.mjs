import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DownloadError, fetchAsset, releaseAssetUrl, sha256 } from './release-asset.mjs'

const redirect = (location) => new Response(null, { status: 302, headers: { location } })
const fake = (routes) => async (url, init) => {
  assert.equal(init.redirect, 'manual')
  assert.equal(init.headers.authorization, undefined)
  const route = routes[String(url)]
  if (!route) throw new Error(`unexpected ${url}`)
  return typeof route === 'function' ? route() : route
}

test('builds only the release download URL shape', () => {
  assert.equal(releaseAssetUrl({ repository: 'a/b', tag: 'x-v1.0.0', asset: 'p-1.0.0.zip' }), 'https://github.com/a/b/releases/download/x-v1.0.0/p-1.0.0.zip')
  assert.equal(releaseAssetUrl({ repository: 'a/b', tag: 'rel/1.0.0', asset: 'p-1.0.0.zip' }), 'https://github.com/a/b/releases/download/rel/1.0.0/p-1.0.0.zip')
  assert.throws(() => releaseAssetUrl({ repository: 'a/b/../../c', tag: 't', asset: 'p.zip' }), DownloadError)
})

test('downloads through GitHub redirects and nothing else', async () => {
  const start = 'https://github.com/a/b/releases/download/v1/p-1.zip'
  const bytes = Uint8Array.of(1, 2, 3)
  const ok = fake({ [start]: redirect('https://objects.githubusercontent.com/x'), 'https://objects.githubusercontent.com/x': new Response(bytes) })
  assert.deepEqual(await fetchAsset(start, { fetchImpl: ok }), bytes)
  assert.equal(sha256(bytes), '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81')
  const rel = fake({ [start]: redirect('https://release-assets.githubusercontent.com/y'), 'https://release-assets.githubusercontent.com/y': new Response(bytes) })
  assert.deepEqual(await fetchAsset(start, { fetchImpl: rel }), bytes)
  await assert.rejects(fetchAsset(start, { fetchImpl: fake({ [start]: redirect('https://evil.example.net/x') }) }), /Refusing/)
  await assert.rejects(fetchAsset(start, { fetchImpl: fake({ [start]: redirect('http://objects.githubusercontent.com/x') }) }), /Refusing/)
  await assert.rejects(fetchAsset(start, { fetchImpl: fake({ [start]: redirect('https://github.com.evil.net/x') }) }), /Refusing/)
  await assert.rejects(fetchAsset('https://objects.githubusercontent.com/x', { fetchImpl: fake({}) }), /starts at github\.com/)
  await assert.rejects(fetchAsset(start, { fetchImpl: fake({ [start]: redirect(start) }) }), /Too many redirects/)
  await assert.rejects(fetchAsset(start, { fetchImpl: fake({ [start]: new Response('no', { status: 404 }) }) }), /status 404/)
})

test('stops reading at the size cap', async () => {
  const start = 'https://github.com/a/b/releases/download/v1/p-1.zip'
  await assert.rejects(fetchAsset(start, { maxBytes: 4, fetchImpl: fake({ [start]: new Response(new Uint8Array(10)) }) }), /larger than 32 MiB/)
  const declared = new Response(new Uint8Array(2), { headers: { 'content-length': '999' } })
  await assert.rejects(fetchAsset(start, { maxBytes: 4, fetchImpl: fake({ [start]: declared }) }), /larger/)
})
