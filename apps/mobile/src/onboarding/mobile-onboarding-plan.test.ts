import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shouldPresentNotificationOptIn } from '../notifications/delivery-policy/notification-opt-in-gate'
import { shouldPresentSessionViewOptIn } from '../session/session-view-opt-in-gate'
import { mobileOnboardingDestination, parseMobileOnboardingSteps } from './mobile-onboarding-plan'

vi.mock('../notifications/delivery-policy/notification-opt-in-gate', () => ({
  shouldPresentNotificationOptIn: vi.fn()
}))
vi.mock('../session/session-view-opt-in-gate', () => ({
  shouldPresentSessionViewOptIn: vi.fn()
}))

describe('mobile onboarding plan', () => {
  beforeEach(() => {
    vi.mocked(shouldPresentNotificationOptIn).mockReset().mockResolvedValue(false)
    vi.mocked(shouldPresentSessionViewOptIn).mockReset().mockResolvedValue(false)
  })

  it('returns to All Bots after pairing, with any remaining onboarding steps first', () => {
    expect(mobileOnboardingDestination([])).toBe('/')
    expect(mobileOnboardingDestination(['session-view', 'notifications'])).toEqual({
      pathname: '/mobile-onboarding',
      params: { steps: 'session-view,notifications' }
    })
  })

  it('parses route steps in canonical order without duplicates', () => {
    expect(parseMobileOnboardingSteps('notifications,unknown,session-view,notifications')).toEqual([
      'session-view',
      'notifications'
    ])
    expect(parseMobileOnboardingSteps('notifications')).toEqual(['notifications'])
  })
})
