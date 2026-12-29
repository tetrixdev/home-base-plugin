/**
 * A real nginx in front, with exactly the lines our `address` command prints. It runs as the
 * tester's own account, from an unpacked copy: nothing is installed.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer } from 'node:net'
import type { TestContext } from 'node:test'
import { tempFolder, until } from './helpers.ts'

export const NGINX = process.env.HOME_BASE_TEST_NGINX ?? join(homedir(), '.cache/home-base-test-nginx/nginx')
export const NAME = 'home.example.org'
export const ANOTHER = 'another.example.org'
export const noNginx = existsSync(NGINX) ? false : `no nginx at ${NGINX}`

/** Below those the system gives out by itself: another test could get such a one before nginx has it. */
const freePort = () => new Promise<number>((done) => {
  const port = 20_000 + Math.floor(Math.random() * 10_000)
  const server = createServer().on('error', () => done(freePort())).listen(port, '127.0.0.1', () => server.close(() => done(port)))
})
const answers = (port: number) => new Promise<boolean>((done) => {
  const socket = connect(port, '127.0.0.1', () => { socket.destroy(); done(true) }).on('error', () => done(false))
})

/**
 * As on a server with other sites: every site has a file in conf.d. `printed` is the output of the
 * address command. Only what the person fills in is filled in here.
 */
export async function nginx(t: TestContext, printed: string | null, conf = join(tempFolder(t), 'conf.d'), { http2 = false } = {}) {
  const folder = tempFolder(t)
  mkdirSync(join(folder, 'tmp'))
  mkdirSync(conf, { recursive: true })
  const [certificate, key] = [join(folder, 'cert.pem'), join(folder, 'key.pem')]
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', `/CN=${NAME}`,
    '-addext', `subjectAltName=DNS:${NAME}`, '-keyout', key, '-out', certificate], { stdio: 'ignore' })
  const port = await freePort()
  // Then it also gets what is for no known name.
  const alone = printed !== null
  const siteOf = (printed: string) => printed.slice(printed.indexOf('server {'), printed.indexOf('\n}\n') + 3)
    // Where the container sees these folders.
    .replaceAll('/etc/nginx/conf.d/', `${conf}/`)
    .replace('# http2 on;', http2 ? 'http2 on;' : '# http2 on;')
    .replace('listen 443 ssl', `listen 127.0.0.1:${port} ssl${alone ? ' default_server' : ''}`)
    .replace('/path/to/fullchain.pem', certificate).replace('/path/to/privkey.pem', key)
  const write = (printed: string) => writeFileSync(join(conf, 'zz-home-base.conf'), siteOf(printed))
  writeFileSync(join(conf, 'another.conf'), `server {
    listen 127.0.0.1:${port} ssl; server_name ${ANOTHER};
    ssl_certificate ${certificate}; ssl_certificate_key ${key};
    location / { return 200 "another site"; }
}
`)
  if (printed) write(printed)
  const temporary = ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'].map((kind) => `${kind}_temp_path ${folder}/tmp/${kind};`).join('\n')
  writeFileSync(join(folder, 'nginx.conf'), `daemon off; pid ${folder}/pid; worker_processes 1; error_log ${folder}/error.log;
events {}
http { access_log ${folder}/access.log; ${temporary}
include ${conf}/*.conf; }
`)
  const options = ['-e', join(folder, 'error.log'), '-p', folder, '-c', join(folder, 'nginx.conf')]
  const child = spawn('setpriv', ['--pdeathsig', 'TERM', NGINX, ...options], { stdio: 'ignore' })
  let stopped = false
  child.on('exit', () => { stopped = true })
  t.after(async () => { child.kill('SIGTERM'); await until(() => stopped, 'nginx stops') })
  for (;;) {
    if (stopped) throw new Error(readFileSync(join(folder, 'error.log'), 'utf8'))
    if (await answers(port)) break
    await new Promise((next) => setTimeout(next, 20))
  }
  const { publicKey } = new X509Certificate(readFileSync(certificate))
  return {
    port,
    /** A new file, then `nginx -t && nginx -s reload`. */
    add(printed: string) {
      write(printed)
      for (const does of [['-t'], ['-s', 'reload']]) execFileSync(NGINX, [...options, ...does], { stdio: 'ignore' })
    },
    log: () => readFileSync(join(folder, 'access.log'), 'utf8') + readFileSync(join(folder, 'error.log'), 'utf8'),
    /** For the browser: this name is here, and this one certificate counts as good. */
    browserFlags: [
      `--host-resolver-rules=MAP ${NAME}:443 127.0.0.1:${port}`,
      `--ignore-certificate-errors-spki-list=${createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64')}`,
    ],
  }
}
