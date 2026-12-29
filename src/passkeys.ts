/** The only file that knows the passkey library. */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { Site } from './site.ts'

export interface Credential {
  credentialId: string
  publicKey: Uint8Array
  counter: number
  transports: string[]
}
export type CreationOptions = PublicKeyCredentialCreationOptionsJSON
export type RequestOptions = PublicKeyCredentialRequestOptionsJSON

const list = (credentials: Credential[]) =>
  credentials.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] }))

export function creationOptions(
  site: Site,
  person: { name: string; handle: Uint8Array },
  existing: Credential[],
): Promise<CreationOptions> {
  return generateRegistrationOptions({
    rpName: 'Home base',
    rpID: site.rpId,
    userName: person.name,
    userID: new Uint8Array(person.handle),
    attestationType: 'none',
    excludeCredentials: list(existing),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
}

export function requestOptions(site: Site, allowed: Credential[], challenge?: Uint8Array<ArrayBuffer>): Promise<RequestOptions> {
  return generateAuthenticationOptions({
    rpID: site.rpId,
    allowCredentials: list(allowed),
    ...(challenge && { challenge }),
    userVerification: 'required',
  })
}

/** The challenge a browser's answer says it answers. Not trusted: only used to look up what we asked. */
export function challengeOf(answer: unknown): string {
  try {
    const { clientDataJSON } = (answer as { response: { clientDataJSON: string } }).response
    const { challenge } = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString())
    return typeof challenge === 'string' ? challenge : ''
  } catch {
    return ''
  }
}

export function credentialIdOf(answer: unknown): string {
  const id = (answer as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : ''
}

/** The new passkey, or null when anything about the answer is wrong. */
export async function checkCreated(site: Site, challenge: string, answer: unknown): Promise<Credential | null> {
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: answer as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.rpId,
      requireUserVerification: true,
    })
    if (!verified) return null
    const { id, publicKey, counter, transports } = registrationInfo.credential
    return { credentialId: id, publicKey, counter, transports: transports ?? [] }
  } catch {
    return null
  }
}

/** The passkey's new counter, or null when anything about the answer is wrong. */
export async function checkUsed(
  site: Site,
  challenge: string,
  answer: unknown,
  credential: Credential,
): Promise<number | null> {
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: answer as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.rpId,
      requireUserVerification: true,
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array(credential.publicKey),
        counter: credential.counter,
      },
    })
    return verified ? authenticationInfo.newCounter : null
  } catch {
    return null
  }
}
