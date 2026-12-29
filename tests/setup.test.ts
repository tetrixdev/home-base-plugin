/** setup/nginx-container.sh with a real nginx, in a small server of its own. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { tempFolder } from './helpers.ts'
import { noNginx } from './nginx.ts'
import { noWorld, world } from './world.ts'

const skip = noNginx || (noWorld ?? false)
const inside = world
const ADD = 'sh setup/nginx-container.sh home.example.org'
const LOOK = `echo "other: $(curl -sk https://another.example.org/)"; echo "ours: $(curl -s https://home.example.org/api/state)"; `

describe('the site in nginx', { concurrency: 4, skip }, () => {
test('added with one command, left alone when it is there, and taken away; the other site and its file stay as they were', async (t) => {
  const place = tempFolder(t)
  mkdirSync(join(place, 'letsencrypt/renewal'), { recursive: true })
  for (const [name, account] of [['a', 'one'], ['b', 'two'], ['c', 'two']]) writeFileSync(join(place, `letsencrypt/renewal/${name}.conf`), `account = ${account}\n`)
  const said = await inside(place, `sum=$(md5sum < /etc/nginx/conf.d/default.conf)
${ADD}; echo "code $?"; ${LOOK}
curl -s https://home.example.org/api/address; echo
${ADD} >/dev/null; echo "again $?"; ${LOOK}
${ADD} undo; echo "undo $?"; ${LOOK}
[ "$sum" = "$(md5sum < /etc/nginx/conf.d/default.conf)" ] && echo untouched`)
  assert.match(said, /works\. Your other sites were not changed[^]*https:\/\/home\.example\.org\/#setup=[^]*code 0\nother: other\nours: \{"localOnly":false\}\n\{"address":"127\.0\.0\.1"\}/)
  assert.match(said, /again 0\nother: other\nours: \{"localOnly":false\}/)
  assert.match(said, /The site is gone[^]*undo 0\nother: other\nours: \nuntouched/)
  const asked = readFileSync(join(place, 'certbot.log'), 'utf8').trim().split('\n')
  assert.equal(asked.length, 2, 'one certificate, and it is taken away')
  assert.match(asked[0]!, /certonly --webroot .* --deploy-hook nginx -s reload --non-interactive --account two$/)
  assert.deepEqual(readdirSync(join(place, 'conf.d')).filter((name) => name.endsWith('.conf')), ['default.conf'])
})

for (const [what, prepare, says] of [
  ['the name does not lead here', { 'no-dns': '' }, /does not lead to this nginx/],
  ['there is no certificate', { 'no-certificates': '' }, /There is no certificate/],
  ['the new site does not work', { 'wrong-certificate': '' }, /does not lead to home base/],
] as const) test(`taken back by itself when ${what}`, async (t) => {
  const place = tempFolder(t)
  mkdirSync(join(place, 'conf.d'))
  for (const [name, text] of Object.entries(prepare)) writeFileSync(join(place, name), text)
  const said = await inside(place, `HOME_BASE_PORT=0 ./home-base install >/dev/null; ${ADD}; echo "code $?"; ./home-base health; docker exec web nginx -t 2>&1; ${LOOK}`)
  assert.match(said, says)
  assert.match(said, /taken away again\. nginx is as it was before\.\n(Home base itself is set to [^]*address off[^]*)?code 1\n[^]*test is successful[^]*other: other\nours: \n/)
  assert.match(said, 'wrong-certificate' in prepare ? /Home base itself is set to[^]*running at https:/ : /before\.\ncode 1\nHome base \S+ is running at http:\/\/localhost/, 'only moved when it had to be tried')
  assert.ok(!existsSync(join(place, 'conf.d/zz-home-base.conf')))
  assert.deepEqual(readdirSync(join(place, 'letsencrypt/renewal')), [], 'nor a certificate')
})
const certificate = (name: string) => `mkdir -p /etc/letsencrypt/live/${name}; cp $PLACE/ca.pem /etc/letsencrypt/live/${name}/fullchain.pem; cp $PLACE/ca.key /etc/letsencrypt/live/${name}/privkey.pem; echo x > /etc/letsencrypt/renewal/${name}.conf\n`
const CERTIFICATES = 'echo "certificates: $(ls /etc/letsencrypt/live | tr "\\n" " ")"; '

test('it only takes away what it made, and only one name', async (t) => {
  const place = tempFolder(t)
  // A certificate that was there before is of somebody else, also for our own name.
  const said = await inside(place, `${certificate('another.example.org')}
sh setup/nginx-container.sh another.example.org undo; echo "nothing $?"
${ADD} >/dev/null; ${LOOK}
sh setup/nginx-container.sh another.example.org undo; echo "other $?"
echo "127.0.0.1 new.example.org" >> /etc/hosts
sh setup/nginx-container.sh new.example.org; echo "second $?"; ./home-base health; ${LOOK} ${CERTIFICATES}
${ADD} undo; ${CERTIFICATES}
${certificate('home.example.org')} ${ADD}; ${CERTIFICATES}
echo '    server_name home.example.org;' > /etc/nginx/conf.d/zz-home-base.conf; sed -i '1i server { listen 80;' /etc/nginx/conf.d/zz-home-base.conf; echo '}' >> /etc/nginx/conf.d/zz-home-base.conf; ${ADD} undo; ${CERTIFICATES}
ls /etc/nginx/conf.d/*.conf`)
  assert.match(said, /^Nothing is changed\. The site this script made is: none\.\nnothing 1\n/)
  assert.match(said, /this script made is: home\.example\.org\.\nother 1\n/)
  assert.match(said, /already has a site here, home\.example\.org, and can have one[^]*second 1\nHome base \S+ is running at https:\/\/home\.example\.org\n(  .*\n)+other: other\nours: \{"localOnly":false\}\ncertificates: another\.example\.org home\.example\.org \n/)
  assert.match(said, /The site is gone[^]*certificates: another\.example\.org \n[^]*taken away again[^]*certificates: another\.example\.org home\.example\.org \n[^]*still there\. Does nothing else use it[^]*home\.example\.org \n\/etc\/nginx\/conf\.d\/default\.conf\n$/)
})

test('other sites do not matter: one with a random part, one that is down, and running it again', async (t) => {
  const place = tempFolder(t)
  mkdirSync(join(place, 'conf.d'))
  writeFileSync(join(place, 'conf.d/x.conf'), 'server { listen 80; server_name third.example.org; location / { return 302 https://login.example.org/?state=$request_id; } }')
  const said = await inside(place, `${ADD} >/dev/null; echo "code $?"
sed -i 's/return 200 other/return 503/' /etc/nginx/conf.d/default.conf; docker exec web nginx -s reload; sleep 1
${ADD}; echo "again $?"; ${LOOK} kill $(cat $HOME/service.pid); sleep 1; ${ADD}; echo "off $?"; ls /etc/nginx/conf.d/zz-home-base.conf`)
  assert.match(said, /code 0\n[^]*is there already, and works\.\nagain 0\n[^]*ours: \{"localOnly":false\}\n/)
  assert.match(said, /Nothing is changed\. The site is there already, but[^]*off 1\n\/etc\/nginx\/conf\.d\/zz-home-base\.conf\n$/)
})

test('HTTP/2 only for our own site, and not with an nginx that cannot do that', async (t) => {
  const old = tempFolder(t)
  writeFileSync(join(old, 'old-nginx'), '')
  const commands = `${ADD} >/dev/null; echo "code $?"; for name in home another; do echo "$name: $(curl -sk --http2 -o /dev/null -w '%{http_code} %{http_version}' https://$name.example.org/)"; done`
  const [now, before] = await Promise.all([inside(tempFolder(t), commands), inside(old, commands)])
  assert.match(now, /code 0\nhome: 200 2\nanother: 200 1\.1\n$/)
  assert.match(before, /code 0\nhome: 200 1\.1\nanother: 200 1\.1\n$/)
})
test('an nginx that listens at one address only is left alone', async (t) => {
  const said = await inside(tempFolder(t), `sed -i 's/listen 80;/listen 127.0.0.2:80;/;s/listen 443 ssl;/listen 127.0.0.2:443 ssl;/' /etc/nginx/conf.d/default.conf; docker exec web nginx -s reload; sleep 1
${ADD}; echo "code $?"; ls /etc/nginx/conf.d`)
  assert.match(said, /listen at one address of the machine only[^]*code 1\ndefault\.conf\n$/)
})
test('visitors with an unknown name keep getting the site they got, or it is not added', async (t) => {
  // As Debian has it: more files are read after conf.d, and nothing is marked as the default.
  const late = `rm /etc/nginx/conf.d/default.conf; mkdir /etc/nginx/late
printf 'server { listen 80 %s; listen 443 ssl %s; server_name another.example.org; ssl_certificate %s/ca.pem; ssl_certificate_key %s/ca.key; location / { return 200 other; } }' "$MARK" "$MARK" $PLACE $PLACE > /etc/nginx/late/x.conf
sed -i 's#^}$#include /etc/nginx/late/*.conf; }#' /etc/nginx/nginx.conf; docker exec web nginx -s reload; sleep 1
${ADD}; echo "code $?"; for at in http https; do echo "unknown: $(curl -sk --resolve x.invalid:80:127.0.0.1 --resolve x.invalid:443:127.0.0.1 $at://x.invalid/)"; done`
  const [first, marked] = await Promise.all([inside(tempFolder(t), `MARK=; ${late}`), inside(tempFolder(t), `MARK=default_server; ${late}`)])
  assert.match(first, /as default_server first[^]*code 1\nunknown: other\nunknown: other\n$/)
  assert.match(marked, /works\.[^]*code 0\nunknown: other\nunknown: other\n$/)
})
test('a marked default that gives no answer, or another redirect each time, stays as it is', async (t) => {
  const with_ = (answer: string) => `rm /etc/nginx/conf.d/default.conf; mkdir /etc/nginx/late
printf 'server { listen 80%s; listen 443 ssl%s; server_name another.example.org; ssl_certificate %s/ca.pem; ssl_certificate_key %s/ca.key; location / { ${answer}; } }' "$MARK" "$MARK" $PLACE $PLACE > /etc/nginx/late/x.conf
sed -i 's#^}$#include /etc/nginx/late/*.conf; }#' /etc/nginx/nginx.conf; docker exec web nginx -s reload; sleep 1
${ADD}; echo "code $?"`
  const [silent, taken, random] = await Promise.all([
    inside(tempFolder(t), `MARK=' default_server'; ${with_('return 444')}`),
    inside(tempFolder(t), `MARK=; ${with_('return 444')}`),
    inside(tempFolder(t), `MARK=' default_server'; ${with_('return 302 https://other.example.org/$request_id')}`)])
  assert.match(silent, /works\.[^]*code 0\n$/)
  assert.match(taken, /as default_server first[^]*code 1\n$/)
  assert.match(random, /works\.[^]*code 0\n$/)
})
})
