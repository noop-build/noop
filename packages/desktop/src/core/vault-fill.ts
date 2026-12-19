import type { WebContents } from 'electron'
import type { VaultFill } from './vault'

/** Runs in an isolated world of the approved top-level page. Do not capture module variables. */
export function fillVaultForm(origin: string, values: VaultFill): boolean {
  if (location.origin !== origin || location.protocol !== 'https:' || window !== window.top) return false
  const visible = (node: Element) => node.getClientRects().length > 0 &&
    node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const inputs = Array.from(document.querySelectorAll('input')).filter(node =>
    !node.disabled && !node.readOnly && visible(node))
  const input = (selector: string) => {
    const matches = inputs.filter(node => node.matches(selector))
    return matches.length === 1 ? matches[0] : undefined
  }
  const fields: [HTMLInputElement, string][] = []
  let submitter: HTMLButtonElement | HTMLInputElement | undefined
  if (values.kind === 'login') {
    const password = input('input[type=password]:not([autocomplete~=new-password])')
    const username = input('[autocomplete~=username]') ?? input('[type=email], [name=username], [name=email]')
    if (!password?.form || !username || !['text', 'email', 'tel'].includes(username.type)) return false
    const buttons = Array.from(password.form.elements).filter((node): node is HTMLButtonElement | HTMLInputElement =>
      (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) && node.type === 'submit' && visible(node))
    if (buttons.length !== 1) return false
    submitter = buttons[0]
    fields.push([username, values.username], [password, values.password])
  } else {
    const number = input('[autocomplete~=cc-number]')
    if (!number) return false
    fields.push([number, values.number])
    const [month, year] = values.expiry.split('/')
    const expiry = input('[autocomplete~=cc-exp]')
    if (expiry) {
      fields.push([expiry, expiry.type === 'month' ? `20${year}-${month}` : values.expiry])
    } else {
      const mm = input('[autocomplete~=cc-exp-month]')
      const yy = input('[autocomplete~=cc-exp-year]')
      if (!mm || !yy) return false
      fields.push([mm, month], [yy, yy.maxLength === 2 ? year : '20' + year])
    }
    if (fields.some(([node]) => !['text', 'tel', 'number', 'month'].includes(node.type))) return false
  }
  const form = fields[0][0].form
  const sameSite = () => {
    if (!form) return true
    const url = new URL(form.action)
    return url.protocol === 'https:' && url.origin === origin && !url.username && !url.password
  }
  if (!sameSite()) return false
  if (fields.some(([node]) => node.form !== form) || new Set(fields.map(([node]) => node)).size !== fields.length) return false
  const isSignIn = () => {
    if (!form || !submitter || !form.isConnected || submitter.form !== form || form.method !== 'post' ||
        (form.target || document.querySelector('base[target]')?.getAttribute('target') || '_self') !== '_self' ||
        submitter.matches('[formaction],[formmethod],[formtarget],[formnovalidate]')) return false
    if (Array.from(form.elements).some(node => node.matches(
      '[autocomplete*="cc-" i], [autocomplete~="new-password" i], [autocomplete~="one-time-code" i], [name="captcha" i]'
    ))) return false
    const label = submitter instanceof HTMLInputElement ? submitter.value : submitter.innerText
    return /^(?:sign[ -]?in|log[ -]?in|登录|登入|登錄)$/i.test((label || submitter.getAttribute('aria-label') || '').trim())
  }
  if (submitter && !isSignIn()) return false
  for (const [node, value] of fields) node.value = value
  for (const [node] of fields) {
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (values.kind === 'payment') return true
  try {
    // Input handlers can replace controls or change the destination. Check again before sending.
    if (!form || !submitter || !sameSite() || !isSignIn() || submitter.disabled || !visible(submitter) ||
        fields.some(([node, value]) => node.form !== form || node.value !== value) || !form.checkValidity()) return false
    form.requestSubmit(submitter)
    return true
  } finally {
    // Native POST has captured its payload. Do not leave credentials for back navigation or a failed login.
    for (const [node] of fields) node.value = ''
  }
}

export async function fillVaultPage(guest: WebContents, origin: string, values: VaultFill) {
  const code = `(${fillVaultForm.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(values)})`
  // Do not propagate evaluation errors: the source contains the values.
  const filled = await guest.executeJavaScriptInIsolatedWorld(1001, [{ code }]).catch(() => false)
  if (filled !== true) throw new Error('Unable to use this form safely. Ask the user to complete it manually. Do not retry.')
  if (values.kind === 'payment') return

  // Wait for a navigation or a same-document form replacement, not just a submit event.
  const deadline = Date.now() + 10_000
  const ready = `document.readyState !== 'loading' && !Array.from(document.querySelectorAll('input[type=password],input[autocomplete~=current-password]'))
    .some(node => node.value || node.getClientRects().length)`
  while (Date.now() < deadline && !guest.isDestroyed()) {
    if (!guest.isLoadingMainFrame() &&
        await guest.executeJavaScriptInIsolatedWorld(1001, [{ code: ready }]).catch(() => false) === true) return
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  throw new Error('Sign-in did not finish. Ask the user to check Noop Browser. Do not submit again.')
}
