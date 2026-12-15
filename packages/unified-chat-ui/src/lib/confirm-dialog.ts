/**
 * Promise-based confirmation built on the native modal `<dialog>`.
 *
 * Replaces `window.confirm`: `showModal()` gives top-layer rendering, an inert
 * page, Esc / back-gesture dismissal and focus return to the invoker for free.
 * The safe action (Cancel) gets `autofocus`, as the dialog guide recommends for
 * destructive confirmations. Resolves `true` only when Confirm is chosen.
 */
export type ConfirmDialogOptions = {
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

const STYLE_ID = 'confirm-dialog-style'

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
.confirm-dialog {
  /* Stay clickable even if a modal library has set pointer-events: none on <body>. */
  pointer-events: auto;
  /* Tailwind preflight sets margin: 0 on every element, which drops the UA's
     margin: auto that centers a modal <dialog>. */
  margin: auto;
  max-inline-size: min(28rem, calc(100vw - 2rem));
  padding: 1.25rem;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 0.75rem;
  background: Canvas;
  color: CanvasText;
  font: inherit;
  box-shadow: 0 18px 42px rgb(0 0 0 / 0.18);
}
.confirm-dialog::backdrop { background: rgb(0 0 0 / 0.35); }
.confirm-dialog h2 { margin: 0 0 0.5rem; font-size: 1rem; font-weight: 600; }
.confirm-dialog p { margin: 0; white-space: pre-line; font-size: 0.875rem; line-height: 1.5; }
.confirm-dialog form { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
.confirm-dialog button {
  font: inherit; font-size: 0.875rem; padding: 0.4rem 0.9rem; border-radius: 0.5rem;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: transparent; color: inherit; cursor: pointer;
}
.confirm-dialog button[value='confirm'] { background: CanvasText; color: Canvas; border-color: transparent; }
.confirm-dialog[data-destructive] button[value='confirm'] { background: #b83b33; color: #fff; }
@media (prefers-reduced-motion: no-preference) {
  .confirm-dialog[open] { animation: confirm-dialog-in 140ms ease-out; }
}
@keyframes confirm-dialog-in { from { opacity: 0; translate: 0 6px; } }
`
  document.head.append(style)
}

export function confirmDialog(
  message: string,
  {
    title = 'Are you sure?',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    destructive = false,
  }: ConfirmDialogOptions = {}
): Promise<boolean> {
  if (
    typeof document === 'undefined' ||
    typeof HTMLDialogElement === 'undefined'
  ) {
    return Promise.resolve(
      typeof window !== 'undefined' ? window.confirm(message) : false
    )
  }

  ensureStyles()
  return new Promise((resolve) => {
    const id = `confirm-dialog-${Math.random().toString(36).slice(2, 9)}`
    const dialog = document.createElement('dialog')
    dialog.className = 'confirm-dialog'
    // Light dismiss where supported; Esc and the back gesture work everywhere.
    dialog.setAttribute('closedby', 'any')
    dialog.setAttribute('aria-labelledby', `${id}-title`)
    dialog.setAttribute('aria-describedby', `${id}-body`)
    if (destructive) dialog.dataset.destructive = ''

    const heading = document.createElement('h2')
    heading.id = `${id}-title`
    heading.textContent = title
    const body = document.createElement('p')
    body.id = `${id}-body`
    body.textContent = message

    const form = document.createElement('form')
    form.method = 'dialog'
    const cancel = document.createElement('button')
    cancel.value = 'cancel'
    cancel.autofocus = true
    cancel.textContent = cancelLabel
    const confirm = document.createElement('button')
    confirm.value = 'confirm'
    confirm.textContent = confirmLabel
    form.append(cancel, confirm)

    dialog.append(heading, body, form)
    dialog.addEventListener(
      'close',
      () => {
        resolve(dialog.returnValue === 'confirm')
        dialog.remove()
      },
      { once: true }
    )
    document.body.append(dialog)
    dialog.showModal()
  })
}
