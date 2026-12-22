import { shouldPresentNotificationOptIn } from '../notifications/delivery-policy/notification-opt-in-gate'
import { shouldPresentSessionViewOptIn } from '../session/session-view-opt-in-gate'

export const MOBILE_ONBOARDING_STEPS = ['session-view', 'notifications'] as const
export type MobileOnboardingStep = (typeof MOBILE_ONBOARDING_STEPS)[number]
export type MobileOnboardingDestination =
  | '/'
  | {
      pathname: '/mobile-onboarding'
      params: { steps: string }
    }

export async function loadMobileOnboardingSteps(): Promise<MobileOnboardingStep[]> {
  // Read independent gates together so complete progress dots do not add serial latency.
  const [showSessionView, showNotifications] = await Promise.all([
    shouldPresentSessionViewOptIn(),
    shouldPresentNotificationOptIn()
  ])
  return MOBILE_ONBOARDING_STEPS.filter(
    (step) =>
      (step === 'session-view' && showSessionView) ||
      (step === 'notifications' && showNotifications)
  )
}

export function mobileOnboardingDestination(
  steps: readonly MobileOnboardingStep[]
): MobileOnboardingDestination {
  if (steps.length === 0) {
    return '/'
  }
  return {
    pathname: '/mobile-onboarding',
    params: { steps: steps.join(',') }
  }
}

export function parseMobileOnboardingSteps(raw: string | undefined): MobileOnboardingStep[] {
  if (!raw) {
    return [...MOBILE_ONBOARDING_STEPS]
  }
  const requested = new Set(raw.split(','))
  const steps = MOBILE_ONBOARDING_STEPS.filter((step) => requested.has(step))
  return steps.length > 0 ? steps : [...MOBILE_ONBOARDING_STEPS]
}
