import { afterEach, expect, it, vi } from 'vitest'
import { getHealth, getMe } from './api'

const reply = (status: number, body: string) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status })))

afterEach(() => vi.unstubAllGlobals())

it('accepts a healthy backend', async () => {
  reply(200, '{"status":"ok"}')
  await expect(getHealth()).resolves.toBeUndefined()
})

it('rejects a different app on the same port', async () => {
  reply(200, '<html>other app</html>')
  await expect(getHealth()).rejects.toThrow('unreadable')
  reply(200, '{"hello":1}')
  await expect(getHealth()).rejects.toThrow('not the BrowseAgent backend')
})

it('turns a network failure into status 0', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  await expect(getHealth()).rejects.toMatchObject({ status: 0 })
})

it('sends the token and surfaces the backend error', async () => {
  reply(401, '{"detail":"Token expired"}')
  await expect(getMe('abc')).rejects.toMatchObject({ status: 401, message: 'Token expired (401)' })
  const options = vi.mocked(fetch).mock.calls[0]![1]!
  expect(options.headers).toEqual({ Authorization: 'Bearer abc' })
})
