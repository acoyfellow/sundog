import assert from 'node:assert/strict'
import test from 'node:test'
import { NAV_LINKS, navLinkClass } from '../src/siteNav.ts'

test('only the current page is emphasized in the navigation', () => {
  const emphasized = active => NAV_LINKS
    .filter(link => navLinkClass(link.key, active).split(' ').includes('font-semibold'))
    .map(link => link.key)
  for (const { key } of NAV_LINKS) assert.deepEqual(emphasized(key), [key])
  assert.deepEqual(emphasized('brand'), [])
})
