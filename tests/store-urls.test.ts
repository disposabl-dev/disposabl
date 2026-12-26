import { describe, expect, test } from 'bun:test'
import {
  buildStoreComplianceUrls,
  getWebPaths,
  legalPaths,
  resolveLegalPage,
  storeCompliancePages,
} from '@disposabl/kit/routes'
import { features } from '../apps/app/lib/features'

const webPaths = getWebPaths(features)

describe('store compliance URL schema', () => {
  test('exposes canonical paths and common store aliases in legalPaths and webPaths', () => {
    const required = [
      '/legal/privacy',
      '/privacy',
      '/privacy-policy',
      '/legal/terms-of-use',
      '/legal/terms',
      '/terms',
      '/terms-of-use',
      '/terms-of-service',
      '/legal/delete-account',
      '/delete-account',
      '/account-deletion',
      '/account/delete',
      '/legal/privacy-request',
      '/privacy-request',
      '/legal/data-deletion',
      '/data-deletion',
      '/legal/support',
      '/support',
      '/help',
      '/contact',
    ]
    for (const path of required) {
      expect(legalPaths).toContain(path)
      expect(webPaths).toContain(path)
    }
    expect(storeCompliancePages.map((p) => p.id)).toEqual([
      'privacy',
      'terms',
      'delete-account',
      'support',
    ])
  })

  test('resolves canonical paths, aliases, .html suffixes, and trailing slashes', () => {
    expect(resolveLegalPage('/legal/privacy')?.id).toBe('privacy')
    expect(resolveLegalPage('/privacy/')?.id).toBe('privacy')
    expect(resolveLegalPage('/legal/terms')?.id).toBe('terms')
    expect(resolveLegalPage('/terms.html')?.id).toBe('terms')
    expect(resolveLegalPage('/terms-of-service')?.id).toBe('terms')
    expect(resolveLegalPage('/legal/delete-account')?.id).toBe('delete-account')
    expect(resolveLegalPage('/delete-account')?.id).toBe('delete-account')
    expect(resolveLegalPage('/account-deletion')?.id).toBe('delete-account')
    expect(resolveLegalPage('/account/delete')?.id).toBe('delete-account')
    expect(resolveLegalPage('/legal/support')?.id).toBe('support')
    expect(resolveLegalPage('/support')?.id).toBe('support')
    expect(resolveLegalPage('/help')?.id).toBe('support')
    expect(resolveLegalPage('/contact')?.id).toBe('support')
    expect(resolveLegalPage('/pricing')).toBeUndefined()
  })

  test('builds canonical absolute store URLs cleanly', () => {
    expect(buildStoreComplianceUrls('https://www.disposabl.dev/')).toEqual({
      privacy: 'https://www.disposabl.dev/legal/privacy',
      terms: 'https://www.disposabl.dev/legal/terms-of-use',
      'delete-account': 'https://www.disposabl.dev/legal/delete-account',
      support: 'https://www.disposabl.dev/legal/support',
    })
  })
})
