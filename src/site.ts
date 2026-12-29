/** Where this home base is reached. Everything about addresses is decided here. */
export interface Site {
  /** The only Host header we answer to, e.g. "localhost:8320". */
  host: string
  /** The only page allowed to send us changes, e.g. "http://localhost:8320". */
  origin: string
  /** The name passkeys belong to: always the exact host name, never a parent domain. */
  rpId: string
  cookie: { name: string; secure: boolean }
  /** Reached at localhost, which every program on this machine shares. The page says so. */
  localOnly: boolean
  /**
   * Only the person's own proxy can reach us, and it says who the client is, in this one header.
   * Without it, no header that a proxy could set is read.
   */
  clientHeader?: 'x-real-ip'
}

/** "Only on this machine". Browsers allow passkeys without https only for the name localhost. */
export function localSite(port: number): Site {
  return {
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    rpId: 'localhost',
    // Cookies ignore ports, so the port is in the name to keep two versions on one computer apart.
    cookie: { name: `home_base_${port}`, secure: false },
    localOnly: true,
  }
}

/** Reached at the person's own name, through their own proxy, which does the https. */
export function publicSite(origin: string): Site {
  const { host, hostname } = new URL(origin)
  return {
    host, origin, rpId: hostname,
    // Browsers accept a name with this beginning only from the exact host itself, over https.
    cookie: { name: '__Host-home_base', secure: true },
    localOnly: false,
    clientHeader: 'x-real-ip',
  }
}
