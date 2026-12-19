import type { WebContents } from 'electron'
import type { VaultFill } from './vault'

/** Runs in an isolated world of the approved top-level page. Do not capture module variables. */
export function fillVaultForm(origin: string, values: VaultFill): boolean {
  if (location.origin !== origin || location.protocol !== 'https:' || window !== window.top) return false
  const inputs = Array.from(document.querySelectorAll('input')).filter(node =>
    !node.disabled && !node.readOnly && node.getClientRects().length > 0 &&
    node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
  const input = (selector: string) => {
    const matches = inputs.filter(node => node.matches(selector))
    return matches.length === 1 ? matches[0] : undefined
  }
  const fields: [HTMLInputElement, string][] = []
  if (values.kind === 'login') {
    const password = input('input[type=password]:not([autocomplete~=new-password])')
    const username = input('[autocomplete~=username]') ?? input('[type=email], [name=username], [name=email]')
    if (!password || !username || !['text', 'email', 'tel'].includes(username.type)) return false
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
  if (form && new URL(form.action, location.href).origin !== origin) return false
  if (fields.some(([node]) => node.form !== form) || new Set(fields.map(([node]) => node)).size !== fields.length) return false
  for (const [node, value] of fields) node.value = value
  for (const [node] of fields) {
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
  }
  return true
}

export async function fillVaultPage(guest: WebContents, origin: string, values: VaultFill) {
  const code = `(${fillVaultForm.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(values)})`
  // Do not propagate evaluation errors: the source contains the values.
  const filled = await guest.executeJavaScriptInIsolatedWorld(1001, [{ code }]).catch(() => false)
  if (filled !== true) throw new Error('Unable to fill this form. Ask the user to complete it manually.')
}
