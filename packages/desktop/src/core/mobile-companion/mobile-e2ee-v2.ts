// Derived from the Orca mobile protocol ("paired E2EE v2"), Copyright (c) 2026 Lovecast Inc.,
// MIT License (see src/NOTICE). Source: src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts,
// mobile-e2ee-v2-framing.ts and node/mobile-e2ee-v2-node-key-schedule.ts. Only the desktop
// (responder) side is kept here. Protocol constant strings must stay byte-identical: the phone
// hard-codes them.
import { createHash, hkdfSync } from 'node:crypto'
import nacl from 'tweetnacl'

export const MOBILE_E2EE_V2_PROTOCOL = 'orca-mobile-e2ee'
const TRANSCRIPT_DOMAIN = 'orca-mobile-e2ee/v2/transcript'
const SALT_LABEL = utf8('orca-mobile-e2ee/v2/salt\0')
const INFO_LABEL = utf8('orca-mobile-e2ee/v2/session\0')

export type MobileE2EEPayloadKind = 'text' | 'binary'
export type MobileE2EEDirection = 'mobile-to-desktop' | 'desktop-to-mobile'

export type MobileE2EEV2Context = {
  protocol: typeof MOBILE_E2EE_V2_PROTOCOL
  initiator: 'mobile'
  responder: 'desktop'
  transport: 'direct'
}

export type MobileE2EEV2Hello = {
  type: 'e2ee_hello'
  v: 2
  clientPublicKeyB64: string
  clientNonceB64: string
  capabilities: { framing: [2]; payloadKinds: ['text', 'binary'] }
  context: MobileE2EEV2Context
}

export type MobileE2EEV2Ready = {
  type: 'e2ee_ready'
  v: 2
  desktopPublicKeyB64: string
  clientNonceB64: string
  desktopNonceB64: string
  selection: { framing: 2; payloadKinds: ['text', 'binary'] }
  context: MobileE2EEV2Context
}

export type MobileE2EEV2KeySchedule = {
  mobileToDesktopKey: Uint8Array
  desktopToMobileKey: Uint8Array
  sessionId: Uint8Array
  transcriptHash: Uint8Array
}

/** Validates a direct-transport v2 hello exactly as the phone sends it; null for anything else. */
export function parseMobileE2EEV2Hello(value: unknown): {
  hello: MobileE2EEV2Hello
  clientPublicKey: Uint8Array
  clientNonce: Uint8Array
} | null {
  if (
    !isExactRecord(value, [
      'type',
      'v',
      'clientPublicKeyB64',
      'clientNonceB64',
      'capabilities',
      'context'
    ]) ||
    value.type !== 'e2ee_hello' ||
    value.v !== 2
  ) {
    return null
  }
  const capabilities = value.capabilities
  if (
    !isExactRecord(capabilities, ['framing', 'payloadKinds']) ||
    !Array.isArray(capabilities.framing) ||
    capabilities.framing.length !== 1 ||
    capabilities.framing[0] !== 2 ||
    !Array.isArray(capabilities.payloadKinds) ||
    capabilities.payloadKinds.length !== 2 ||
    capabilities.payloadKinds[0] !== 'text' ||
    capabilities.payloadKinds[1] !== 'binary'
  ) {
    return null
  }
  const context = value.context
  if (
    !isExactRecord(context, ['protocol', 'initiator', 'responder', 'transport']) ||
    context.protocol !== MOBILE_E2EE_V2_PROTOCOL ||
    context.initiator !== 'mobile' ||
    context.responder !== 'desktop' ||
    context.transport !== 'direct'
  ) {
    return null
  }
  const clientPublicKey = decodeCanonicalBase64(value.clientPublicKeyB64, 32)
  const clientNonce = decodeCanonicalBase64(value.clientNonceB64, 32)
  if (!clientPublicKey || !clientNonce) {
    return null
  }
  return { hello: value as MobileE2EEV2Hello, clientPublicKey, clientNonce }
}

export function buildMobileE2EEV2Ready(
  hello: MobileE2EEV2Hello,
  desktopPublicKey: Uint8Array,
  desktopNonce: Uint8Array
): MobileE2EEV2Ready {
  return {
    type: 'e2ee_ready',
    v: 2,
    desktopPublicKeyB64: encodeBase64(desktopPublicKey),
    clientNonceB64: hello.clientNonceB64,
    desktopNonceB64: encodeBase64(desktopNonce),
    selection: { framing: 2, payloadKinds: ['text', 'binary'] },
    context: { ...hello.context }
  }
}

export function encodeMobileE2EEV2Transcript(args: {
  hello: MobileE2EEV2Hello
  ready: MobileE2EEV2Ready
  clientPublicKey: Uint8Array
  desktopPublicKey: Uint8Array
  clientNonce: Uint8Array
  desktopNonce: Uint8Array
}): Uint8Array {
  const { hello, ready } = args
  const fields: [string, Uint8Array][] = [
    ['domain', utf8(TRANSCRIPT_DOMAIN)],
    ['mobile-to-desktop.type', utf8(hello.type)],
    ['mobile-to-desktop.version', uint32(hello.v)],
    ['mobile-to-desktop.client-public-key', args.clientPublicKey],
    ['mobile-to-desktop.client-nonce', args.clientNonce],
    ['mobile-to-desktop.capabilities.framing', encodeNumberList(hello.capabilities.framing)],
    ['mobile-to-desktop.capabilities.payload-kinds', encodeStringList(hello.capabilities.payloadKinds)],
    ['mobile-to-desktop.context.protocol', utf8(hello.context.protocol)],
    ['mobile-to-desktop.context.initiator', utf8(hello.context.initiator)],
    ['mobile-to-desktop.context.responder', utf8(hello.context.responder)],
    ['mobile-to-desktop.context.transport', utf8(hello.context.transport)],
    ['mobile-to-desktop.context.relay-host-id', utf8('')],
    ['desktop-to-mobile.type', utf8(ready.type)],
    ['desktop-to-mobile.version', uint32(ready.v)],
    ['desktop-to-mobile.desktop-public-key', args.desktopPublicKey],
    ['desktop-to-mobile.client-nonce-echo', args.clientNonce],
    ['desktop-to-mobile.desktop-nonce', args.desktopNonce],
    ['desktop-to-mobile.selection.framing', uint32(ready.selection.framing)],
    ['desktop-to-mobile.selection.payload-kinds', encodeStringList(ready.selection.payloadKinds)],
    ['desktop-to-mobile.context.protocol', utf8(ready.context.protocol)],
    ['desktop-to-mobile.context.initiator', utf8(ready.context.initiator)],
    ['desktop-to-mobile.context.responder', utf8(ready.context.responder)],
    ['desktop-to-mobile.context.transport', utf8(ready.context.transport)],
    ['desktop-to-mobile.context.relay-host-id', utf8('')]
  ]
  return concatBytes(
    fields.map(([name, value]) =>
      concatBytes([uint32(utf8(name).length), utf8(name), uint32(value.length), value])
    )
  )
}

export function deriveMobileE2EEV2KeySchedule(args: {
  sharedSecret: Uint8Array
  transcript: Uint8Array
  clientNonce: Uint8Array
  desktopNonce: Uint8Array
}): MobileE2EEV2KeySchedule {
  const transcriptHash = sha256(args.transcript)
  const salt = sha256(concatBytes([SALT_LABEL, args.clientNonce, args.desktopNonce]))
  const info = concatBytes([INFO_LABEL, transcriptHash])
  const expanded = new Uint8Array(hkdfSync('sha256', args.sharedSecret, salt, info, 96))
  return {
    mobileToDesktopKey: expanded.slice(0, 32),
    desktopToMobileKey: expanded.slice(32, 64),
    sessionId: expanded.slice(64, 96),
    transcriptHash
  }
}

const NONCE_LENGTH = 24
const SESSION_ID_LENGTH = 32
const HEADER_LENGTH = SESSION_ID_LENGTH + 1 + 1 + 8
const FRAME_VERSION = 2

export function sealMobileE2EEV2Frame(args: {
  payload: Uint8Array
  key: Uint8Array
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array {
  const nonce = encodeNonce(args)
  const plaintext = concatBytes([encodeHeader(args), args.payload])
  return concatBytes([nonce, nacl.secretbox(plaintext, nonce, args.key)])
}

export function openMobileE2EEV2Frame(args: {
  frame: Uint8Array
  key: Uint8Array
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array | null {
  if (args.frame.length < NONCE_LENGTH + nacl.secretbox.overheadLength + HEADER_LENGTH) {
    return null
  }
  const nonce = encodeNonce(args)
  if (!equalBytes(args.frame.subarray(0, NONCE_LENGTH), nonce)) {
    return null
  }
  const plaintext = nacl.secretbox.open(args.frame.subarray(NONCE_LENGTH), nonce, args.key)
  if (!plaintext || !equalBytes(plaintext.subarray(0, HEADER_LENGTH), encodeHeader(args))) {
    return null
  }
  return plaintext.slice(HEADER_LENGTH)
}

/** Canonical padded standard base64 of exactly `length` bytes; null for anything else. */
export function decodeCanonicalBase64(value: unknown, length?: number): Uint8Array | null {
  if (
    typeof value !== 'string' ||
    (length !== undefined && value.length !== Math.ceil(length / 3) * 4) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    return null
  }
  const bytes = new Uint8Array(Buffer.from(value, 'base64'))
  if ((length !== undefined && bytes.length !== length) || encodeBase64(bytes) !== value) {
    return null
  }
  return bytes
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index++) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}

function encodeHeader(args: {
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array {
  const header = new Uint8Array(HEADER_LENGTH)
  header.set(args.sessionId, 0)
  header[SESSION_ID_LENGTH] = args.direction === 'mobile-to-desktop' ? 0 : 1
  header[SESSION_ID_LENGTH + 1] = args.payloadKind === 'text' ? 0 : 1
  writeUint64(header, SESSION_ID_LENGTH + 2, args.counter)
  return header
}

function encodeNonce(args: {
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array {
  const nonce = new Uint8Array(NONCE_LENGTH)
  nonce.set(args.sessionId.subarray(0, 12), 0)
  nonce[12] = FRAME_VERSION
  nonce[13] = args.direction === 'mobile-to-desktop' ? 0 : 1
  nonce[14] = args.payloadKind === 'text' ? 0 : 1
  nonce[15] = 0
  writeUint64(nonce, 16, args.counter)
  return nonce
}

function writeUint64(target: Uint8Array, offset: number, value: bigint): void {
  let remaining = value
  for (let index = 7; index >= 0; index--) {
    target[offset + index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
}

function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytes).digest())
}

function encodeNumberList(values: readonly number[]): Uint8Array {
  return concatBytes([uint32(values.length), ...values.map(uint32)])
}

function encodeStringList(values: readonly string[]): Uint8Array {
  return concatBytes([
    uint32(values.length),
    ...values.map((value) => {
      const bytes = utf8(value)
      return concatBytes([uint32(bytes.length), bytes])
    })
  ])
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, false)
  return bytes
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function isExactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}
