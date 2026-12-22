// Vite resolves `?url` imports to the emitted asset URL.
declare module '*.svg?url' {
  const src: string
  export default src
}
