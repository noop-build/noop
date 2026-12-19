import type { WebContents } from 'electron'
import type { VaultFill } from './vault'

/** Runs in an isolated world of the approved top-level page. Do not capture module variables. */
export function fillVaultForm(origin: string, values: VaultFill | { kind: 'totp' }, code?: string): boolean | 'totp' {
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
  const codeSelector = '[autocomplete~="one-time-code" i],[name="totp" i],[name="otp" i]'
  const otp = values.kind !== 'payment' ? input(codeSelector) : undefined
  if (values.kind !== 'payment') {
    if (values.kind === 'login') {
      const password = input('input[type=password]:not([autocomplete~=new-password])')
      const username = input('[autocomplete~=username]') ?? input('[type=email], [name=username], [name=email]')
      if (!password?.form || !username || !['text', 'email', 'tel'].includes(username.type)) return false
      fields.push([username, values.username], [password, values.password])
    } else if (!otp || inputs.some(node => node.type === 'password')) return false
    if (otp) {
      if (!['text', 'number', 'tel'].includes(otp.type) || otp.value || !otp.form ||
          /\b(sms|text message|email code|payment|checkout|transaction|purchase)\b|短信|邮箱验证码|支付|付款/i.test(otp.form.innerText)) return false
      fields.push([otp, code ?? ''])
    } else if (code) return false
    const target = fields[0][0].form
    if (!target) return false
    const buttons = Array.from(target.elements).filter((node): node is HTMLButtonElement | HTMLInputElement =>
      (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) && node.type === 'submit' && visible(node))
    if (buttons.length !== 1) return false
    submitter = buttons[0]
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
    if (Array.from(form.elements).some(node =>
      node.matches('[autocomplete*="cc-" i],[autocomplete~="new-password" i],[name="captcha" i]') ||
      (node !== otp && node.matches(codeSelector))) || form.querySelector('iframe[title*="captcha" i]')) return false
    const label = submitter instanceof HTMLInputElement ? submitter.value : submitter.innerText
    const action = (label || submitter.getAttribute('aria-label') || '').trim()
    return /^(?:sign[ -]?in|log[ -]?in|登录|登入|登錄)$/i.test(action) ||
      (values.kind === 'totp' && /^(?:verify(?: code)?|continue|验证|验证并登录|继续)$/i.test(action))
  }
  if (submitter && !isSignIn()) return false
  if (otp && !code) return 'totp'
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

export async function fillVaultPage(guest: WebContents, origin: string, values: VaultFill, issueTotp?: () => Promise<string>) {
  const evaluate = (code: string) => guest.executeJavaScriptInIsolatedWorld(1001, [{ code }]).catch(() => false)
  const submit = async (fields: VaultFill | { kind: 'totp' }) => {
    // Never propagate evaluation errors. The script contains the form values.
    const run = (otp?: string) => evaluate(`(${fillVaultForm.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(fields)}, ${JSON.stringify(otp)})`)
    let result = await run()
    if (result === 'totp' && issueTotp) {
      const code = await issueTotp()
      issueTotp = undefined
      result = await run(code)
    }
    if (result !== true) throw new Error('Unable to use this form safely. Ask the user to complete it manually. Do not retry.')
  }
  await submit(values)
  if (values.kind === 'payment') return

  // Wait for a navigation or a same-document form replacement, not just a submit event.
  let deadline = Date.now() + 10_000
  let readySince = 0
  const ready = `document.readyState !== 'loading' && !Array.from(document.querySelectorAll('input[type=password],input[autocomplete~=current-password]'))
    .some(node => node.value || node.getClientRects().length) &&
    (Array.from(document.querySelectorAll('input[autocomplete~="one-time-code" i],input[name="totp" i],input[name="otp" i]'))
      .some(node => node.getClientRects().length) ? 'totp' : true)`
  while (Date.now() < deadline && !guest.isDestroyed()) {
    const state = !guest.isLoadingMainFrame() && await evaluate(ready)
    if (state === true) {
      readySince ||= Date.now()
      if (!issueTotp || Date.now() - readySince >= 450) return
    } else {
      readySince = 0
      if (state === 'totp' && issueTotp) {
        await submit({ kind: 'totp' })
        deadline = Date.now() + 10_000
      }
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  throw new Error('Sign-in did not finish. Ask the user to check Noop Browser. Do not submit again.')
}
