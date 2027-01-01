FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY hosted ./hosted
COPY docs/design/PluginLogo.svg ./docs/design/PluginLogo.svg
RUN bun run build:hosted

FROM oven/bun:1.5.0
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends chromium chromium-sandbox && rm -rf /var/lib/apt/lists/*
ENV CHROME_BIN=/usr/bin/chromium
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile && ln -s /app/src/cli/index.ts /usr/local/bin/pmx-canvas && mkdir /data && chown bun:bun /data
COPY src ./src
COPY dist/canvas ./dist/canvas
COPY dist/json-render ./dist/json-render
COPY --from=build /app/dist/hosted ./dist/hosted
USER bun
ENV PMX_CANVAS_DATA_DIR=/data/live PMX_CANVAS_HOST=0.0.0.0 PMX_CANVAS_PORT=4313
VOLUME ["/data"]
EXPOSE 4313
HEALTHCHECK CMD bun -e 'const r=await fetch(`http://127.0.0.1:${process.env.PMX_CANVAS_PORT}/health`); const h=await r.json(); process.exit(r.ok && h.ok && h.configured ? 0 : 1)'
ENTRYPOINT ["pmx-canvas"]
CMD ["serve"]
