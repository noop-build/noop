import { createContext, useContext, type ReactNode } from "react"

const PortalContainerContext = createContext<HTMLElement | null>(null)

/**
 * Where the package's popovers, menus, selects, tooltips, hover cards and
 * dialogs portal to. Without a provider they portal to `document.body`.
 * A host uses this to mount them inside an element that carries its theme scope.
 */
export function PortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null
  children: ReactNode
}) {
  return (
    <PortalContainerContext.Provider value={container}>
      {children}
    </PortalContainerContext.Provider>
  )
}

/** The portal container to pass to a Radix `Portal`; `undefined` means `document.body`. */
export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined
}
