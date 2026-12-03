# The FD workbench (fd-transport, issuer model, judge, certification in one process; see ADR 0001).
# Node runs the TypeScript sources directly: there is no build step.
#
#   docker build -t fd-workbench fd/
#   docker run -p 7443:7443 -v fd-data:/data -e FD_CONTROL_TOKEN=<secret ≥ 32 chars> fd-workbench
#
# Behind a TLS-terminating proxy, serve plain HTTP and give the public https origin, since every
# bap_uri / bpp_uri must be https:
#   ... fd-workbench start --host 0.0.0.0 --port 7443 --state /data --http --origin https://fd.example.in
FROM node:24-alpine
RUN apk add --no-cache openssl
WORKDIR /fd
COPY package.json package-lock.json tsconfig.json ./
COPY packages packages
COPY apps apps
COPY tools tools
COPY spec spec
COPY upstream upstream
COPY traceability traceability
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 7443
ENTRYPOINT ["node", "apps/fd-workbench/src/cli.ts"]
CMD ["start", "--host", "0.0.0.0", "--port", "7443", "--state", "/data"]
