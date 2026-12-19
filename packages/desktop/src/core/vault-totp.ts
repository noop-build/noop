import { TOTP, URI } from 'otpauth'

/** Keep issuer, account labels, and extra URI parameters out of the stored secret. */
export function parseVaultTotp(value: string): TOTP {
  const invalid = 'Enter a valid Base32 setup key or a 6- or 8-digit otpauth://totp/ URI.'
  if (typeof value !== 'string' || value.length > 4096) throw new Error(invalid)
  try {
    const input = value.trim()
    const otp = /^otpauth:\/\//i.test(input) ? URI.parse(input)
      : new TOTP({ secret: input.replace(/[\s-]/g, '').toUpperCase() })
    if (otp instanceof TOTP && otp.secret.bytes.length >= 10 &&
        [6, 8].includes(otp.digits) && ['SHA1', 'SHA256', 'SHA512'].includes(otp.algorithm) &&
        Number.isSafeInteger(otp.period) && otp.period > 0 && otp.period <= 120) {
      return new TOTP({ secret: otp.secret, algorithm: otp.algorithm, digits: otp.digits, period: otp.period })
    }
  } catch {
    // Parser diagnostics may contain the setup key.
  }
  throw new Error(invalid)
}
