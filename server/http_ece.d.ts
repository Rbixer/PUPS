declare module 'http_ece' {
  import type { ECDH } from 'node:crypto'
  export function encrypt(payload: Buffer, options: {
    version: string
    dh: string
    privateKey: ECDH
    salt: string
    authSecret: string
  }): Buffer
}
