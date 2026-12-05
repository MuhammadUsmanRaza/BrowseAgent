import { expect, it } from 'vitest'
import { hostsFromOrigins, siteOf, whyUnsupported } from './sites'

it('asks for exactly one host', () => {
  expect(siteOf('https://shop.example/a?b=1')).toEqual({ host: 'shop.example', pattern: 'https://shop.example/*' })
  expect(siteOf('http://127.0.0.1:8080/')?.pattern).toBe('http://127.0.0.1/*')
})

it.each(['chrome://version', 'file:///c:/x', 'about:blank', 'javascript:alert(1)', 'chrome-extension://abc/x', '', undefined])(
  'does not work on %s',
  (url) => {
    expect(siteOf(url)).toBeNull()
    expect(whyUnsupported(url)).toContain('normal web pages')
  },
)

it('explains the Chrome Web Store', () => {
  expect(whyUnsupported('https://chromewebstore.google.com/detail/x')).toContain('Web Store')
  expect(whyUnsupported('https://chrome.google.com/webstore/x')).toContain('Web Store')
  expect(whyUnsupported('https://chrome.google.com/other')).toBeNull()
})

it('turns granted origins into the allowlist', () => {
  expect(
    hostsFromOrigins([
      'https://Shop.example/*', 'http://shop.example/*', 'http://127.0.0.1/*', 'https://[::1]/*',
      'https://*.example.com/*', '<all_urls>', 'https://*/*', 'file:///*', 'https://a.example/path/*',
    ]),
  ).toEqual(['127.0.0.1', '::1', 'shop.example'])
})
