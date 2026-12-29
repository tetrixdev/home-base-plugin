/** What a web server of the person's own needs. We only show it and never change their server. */
import { basename, dirname, join } from 'node:path'
import type { Site } from './site.ts'

export function proxyLines(site: Site, folder: string, socket: string, chosen: boolean): string {
  const { host, hostname, port } = new URL(site.origin)
  const headers = `proxy_set_header Host $host${port ? `:${port}` : ''};
        proxy_set_header X-Real-IP $remote_addr;`
  // A folder in conf.d is for an nginx in a container, which has it under this name.
  const inside = chosen && basename(dirname(folder)) === 'conf.d' ? `/etc/nginx/conf.d/${basename(folder)}` : folder
  return `Home base answers on the socket ${join(folder, socket)}
${chosen ? '' : `Only your own account can get there. For a web server under another account, choose a folder that it can get to:
      ./home-base install ${site.origin} /srv/home-base
`}
nginx in a container on this machine?   sh setup/nginx-container.sh ${host}
No web server yet?                      sh setup/caddy.sh ${host}

For another nginx, add this in a new file of its own. The certificate for ${hostname} has to be there first:

server {
    listen ${port || 443} ssl;
    # http2 on;   # Loads faster. Only from nginx 1.25.1 on.
    server_name ${hostname};
    server_tokens off;

    ssl_certificate     /path/to/fullchain.pem;   # as in your other sites
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://unix:${inside}/${socket}:;
        proxy_http_version 1.1;
        ${headers}
        proxy_set_header Connection "";
    }

    # Live connections, which stay open for hours.
    location /live/ {
        proxy_pass http://unix:${inside}/${socket}:;
        proxy_http_version 1.1;
        ${headers}
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }
}

Another web server has to do the same: keep the Host, set X-Real-IP to the visitor's own address, and pass on WebSockets.
Then ${site.origin}/api/address, asked from another place, gives your own address on the internet.
`
}
