import { useEffect, useState, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowUpRight, ChevronLeft, X } from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import type { LinkWalletStatus } from '../../../integrations'
import { LinkMark } from './model'

export function useLinkWallet() {
  const [status, setStatus] = useState<LinkWalletStatus>({ state: 'disconnected' })
  const [disconnecting, setDisconnecting] = useState(false)
  useEffect(() => {
    const api = window.noopDesktop.linkWallet
    let live = true
    const unsubscribe = api.onChanged(next => { live = false; setStatus(next) })
    void api.status().then(next => { if (live) setStatus(next) }, () => {})
    return () => { live = false; unsubscribe() }
  }, [])
  const call = async (action: () => Promise<LinkWalletStatus | void>) => {
    try {
      const next = await action()
      if (next) setStatus(next)
    } catch (cause) {
      setStatus(current => ({ state: current.state === 'connecting' ? 'disconnected' : current.state, error: ipcErrorMessage(cause, 'Could not reach Link.') }))
    }
  }
  const api = window.noopDesktop.linkWallet
  return {
    status,
    disconnecting,
    connect: () => {
      // The phrase takes a few seconds: link-cli has to start first.
      setStatus({ state: 'connecting' })
      return call(() => api.connect())
    },
    cancel: () => call(async () => { await api.cancel(); return { state: 'disconnected' } }),
    disconnect: async () => {
      setDisconnecting(true)
      await call(() => api.disconnect())
      setDisconnecting(false)
    },
  }
}

export type LinkWallet = ReturnType<typeof useLinkWallet>

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 border-t px-4 py-3 first:border-t-0">
      <span className="text-sm">{label}</span>
      <span className="min-w-0 text-right text-sm text-muted-foreground">{children}</span>
    </div>
  )
}

/** Content of the Link dialog: connect, the phrase to compare while connecting, and disconnect. */
export function LinkPage({ wallet, close }: { wallet: LinkWallet; close(): void }) {
  const { status, disconnecting } = wallet
  return (
    <>
      <header className="flex items-center justify-between px-4 pt-4">
        <Button type="button" variant="ghost" size="icon-pill" aria-label="Back to Vault" onClick={close}><ChevronLeft /></Button>
        <Dialog.Close asChild>
          <Button type="button" variant="ghost" size="icon-pill" aria-label="Close"><X /></Button>
        </Dialog.Close>
      </header>
      <div className="min-h-0 overflow-y-auto px-10 pt-2 pb-10">
        <div className="flex items-center gap-4">
          <LinkMark className="size-14 rounded-[13px]" />
          <Dialog.Title className="min-w-0 flex-1 text-xl font-medium">Link</Dialog.Title>
          {status.state === 'disconnected' && <Button type="button" variant="strong" size="pill" onClick={() => void wallet.connect()}>Connect</Button>}
          {status.state === 'connected' && (
            <>
              <span className="text-[13px] text-muted-foreground" role="status">Connected</span>
              <Button type="button" variant="soft" size="pill" disabled={disconnecting} onClick={() => void wallet.disconnect()}>{disconnecting ? 'Disconnecting…' : 'Disconnect'}</Button>
            </>
          )}
        </div>
        <Dialog.Description className="mt-4 text-sm leading-relaxed text-muted-foreground">
          Pay with one-time cards from your Link wallet. You approve every purchase in Link.
        </Dialog.Description>
        {status.error && <p role="alert" className="mt-4 text-[13px] text-destructive">{status.error}</p>}
        {status.state === 'connecting' && (
          <div className="mt-6 grid gap-3 rounded-xl border p-5" role="status">
            {status.phrase ? (
              <>
                <p className="font-mono text-2xl tracking-wide break-words select-text">{status.phrase}</p>
                <p className="text-sm text-muted-foreground">Approve in the Link page that just opened. Check that it shows this phrase.</p>
              </>
            ) : <p className="text-sm text-muted-foreground">Opening Link in your browser…</p>}
            <Button type="button" variant="soft" size="pill" className="w-fit" onClick={() => void wallet.cancel()}>Cancel</Button>
          </div>
        )}
        <h3 className="mt-8 px-1 pb-2 text-xs text-muted-foreground">Information</h3>
        <div className="rounded-xl border">
          <InfoRow label="Developer">Stripe</InfoRow>
          <InfoRow label="Website">
            <a href="https://link.com" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground hover:underline underline-offset-4">
              link.com<ArrowUpRight className="size-3.5" aria-hidden="true" />
            </a>
          </InfoRow>
          <InfoRow label="Available to">All your agents</InfoRow>
          <InfoRow label="Approval">Every purchase, in Link</InfoRow>
        </div>
        <p className="mt-3 px-1 text-xs text-muted-foreground">Link agent payments are not available in every country.</p>
      </div>
    </>
  )
}
