FROM docker/buildx-bin:0.38.1@sha256:0b7d9e66e81dd1155639421b8342f9731f8bb67cb11b58663f938d9c6e9b6eef AS buildx

FROM amazonlinux:2023.12.20260710.0@sha256:2d3d063f7fc9fed492a1a7286a88f9852e9b391aa7a6fe91dedbb8381e0bb5b0

ARG NODE_VERSION=24.22.1
ARG NODE_SHA256=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
ARG NPM_VERSION=12.0.2
ARG NPM_SHA512=b885e890b9418fa1693544d05f53e64f9a73ec194837d4258b15fecdd692347b1dd2a517b1b0cbaf9d31cd8e92c3b70956bd2ecc72833a57b4b3098f5bfa7943
ARG NPM_TAR_VERSION=7.5.21
ARG NPM_TAR_SHA512=5dd86d0af94ccb0c31a425bc604ab794e5c126950f4d1d8e1c77302cf3b71f0b09a8e1dad8e93fa09eebb86ce9f89acaa113d50b327001d123a8b5bfbcd44f1c
ARG BLAME_NPM_VERSION=11.19.0
ARG BLAME_PNPM_VERSION=10.34.4
# pnpm 10 vendors cross-spawn in its standalone distribution.
ARG PNPM_CROSS_SPAWN_VERSION=7.1.2
ARG PNPM_CROSS_SPAWN_SHA512=f013cadabfac2960bcb038a74702f0ac532ada55d3041c33618101f4b882ce77ccbab3a2e053af41f96add738b186f873dd3125697be93fb3debe02d0c43a03e
ARG BLAME_YARN_VERSION=1.22.22
ARG DOCKER_VERSION=29.9.2
ARG DOCKER_SHA256=9ac225999fd5e863f7694c728ef23d480616b1e5639328fa309befd4243d69eb
ARG COMPOSE_VERSION=5.6.1
ARG COMPOSE_SHA256=47737f4236e6d3ccea7291995203f8f018058783b4c3a9469119811a0b5db8c0
ARG GH_VERSION=2.103.3
ARG GH_SHA256=4c806978ffce1cec70853302a56d70ac6da4f19bae7adca4e1a8ab00633dd91d
# Chrome for Testing publishes no sha256: this is the one of the zip fetched
# on 2026-11-29, whose size and MD5 matched the bucket's own (x-goog-hash).
# Take a new version from the Stable channel of
# https://googlechromelabs.github.io/chrome-for-testing/ and hash it the same way.
ARG CHROMIUM_VERSION=158.0.8127.88
ARG CHROMIUM_SHA256=63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b
ARG BLAME_RUNNER_VERSION=0.3.20
ARG BLAME_RUNNER_IMAGE_DIGEST=sha256:development

RUN dnf upgrade -y \
    && dnf install -y \
      ca-certificates findutils git gzip iproute iptables-nft nftables procps-ng shadow-utils sudo tar util-linux wget xz \
    && dnf clean all \
    && curl --fail --silent --show-error --location \
      "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      --output /tmp/node.tar.xz \
    && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum --check --strict \
    && tar -xJf /tmp/node.tar.xz --strip-components=1 -C /usr/local \
    && curl --fail --silent --show-error --location \
      "https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz" \
      --output /tmp/npm.tgz \
    && echo "${NPM_SHA512}  /tmp/npm.tgz" | sha512sum --check --strict \
    && npm install --global /tmp/npm.tgz --ignore-scripts \
    && for spec in "npm:${BLAME_NPM_VERSION}" "pnpm:${BLAME_PNPM_VERSION}" "yarn:${BLAME_YARN_VERSION}"; do \
      name="${spec%%:*}"; version="${spec#*:}"; destination="/opt/blame/package-managers/${name}/${version}"; \
      mkdir -p "${destination}/bin"; \
      npm install --prefix "${destination}" --omit=dev --ignore-scripts "${name}@${version}"; \
      ln -s "../node_modules/.bin/${name}" "${destination}/bin/${name}"; \
    done \
    && curl --fail --silent --show-error --location \
      "https://registry.npmjs.org/tar/-/tar-${NPM_TAR_VERSION}.tgz" \
      --output /tmp/npm-tar.tgz \
    && echo "${NPM_TAR_SHA512}  /tmp/npm-tar.tgz" | sha512sum --check --strict \
    && for destination in \
      /usr/local/lib/node_modules/npm/node_modules/tar \
      "/opt/blame/package-managers/npm/${BLAME_NPM_VERSION}/node_modules/npm/node_modules/tar" \
      "/opt/blame/package-managers/pnpm/${BLAME_PNPM_VERSION}/node_modules/pnpm/dist/node_modules/tar"; do \
      rm -rf "${destination}"; \
      mkdir -p "${destination}"; \
      tar -xzf /tmp/npm-tar.tgz --strip-components=1 -C "${destination}"; \
    done \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/tar/package.json').version")" = "${NPM_TAR_VERSION}" \
    && test "$(node -p "require('/opt/blame/package-managers/npm/${BLAME_NPM_VERSION}/node_modules/npm/node_modules/tar/package.json').version")" = "${NPM_TAR_VERSION}" \
    && test "$(node -p "require('/opt/blame/package-managers/pnpm/${BLAME_PNPM_VERSION}/node_modules/pnpm/dist/node_modules/tar/package.json').version")" = "${NPM_TAR_VERSION}" \
    && curl --fail --silent --show-error --location \
      "https://registry.npmjs.org/cross-spawn/-/cross-spawn-${PNPM_CROSS_SPAWN_VERSION}.tgz" \
      --output /tmp/pnpm-cross-spawn.tgz \
    && echo "${PNPM_CROSS_SPAWN_SHA512}  /tmp/pnpm-cross-spawn.tgz" | sha512sum --check --strict \
    && pnpm_cross_spawn="/opt/blame/package-managers/pnpm/${BLAME_PNPM_VERSION}/node_modules/pnpm/dist/node_modules/cross-spawn" \
    && test -f "${pnpm_cross_spawn}/package.json" \
    && rm -rf "${pnpm_cross_spawn}" \
    && mkdir -p "${pnpm_cross_spawn}" \
    && tar -xzf /tmp/pnpm-cross-spawn.tgz --strip-components=1 -C "${pnpm_cross_spawn}" \
    && test "$(node -p 'require(process.argv[1]).version' "${pnpm_cross_spawn}/package.json")" = "${PNPM_CROSS_SPAWN_VERSION}" \
    && rm /tmp/pnpm-cross-spawn.tgz \
    && curl --fail --silent --show-error --location \
      "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_VERSION}.tgz" \
      --output /tmp/docker.tar.gz \
    && echo "${DOCKER_SHA256}  /tmp/docker.tar.gz" | sha256sum --check --strict \
    && tar -xzf /tmp/docker.tar.gz -C /tmp \
    && install -m 0755 /tmp/docker/docker /tmp/docker/docker-init /tmp/docker/docker-proxy /tmp/docker/dockerd /tmp/docker/containerd /tmp/docker/containerd-shim-runc-v2 /tmp/docker/runc /usr/local/bin/ \
    && mkdir -p /usr/local/lib/docker/cli-plugins \
    && curl --fail --silent --show-error --location \
      "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-x86_64" \
      --output /usr/local/lib/docker/cli-plugins/docker-compose \
    && echo "${COMPOSE_SHA256}  /usr/local/lib/docker/cli-plugins/docker-compose" | sha256sum --check --strict \
    && chmod 0755 /usr/local/lib/docker/cli-plugins/docker-compose \
    && curl --fail --silent --show-error --location \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
      --output /tmp/gh.tar.gz \
    && echo "${GH_SHA256}  /tmp/gh.tar.gz" | sha256sum --check --strict \
    && tar -xzf /tmp/gh.tar.gz -C /tmp \
    && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh \
    && /usr/local/bin/gh --version | head -n 1 | grep -q "^gh version ${GH_VERSION} " \
    && rm -rf /tmp/node.tar.xz /tmp/npm.tgz /tmp/npm-tar.tgz /tmp/docker /tmp/docker.tar.gz /tmp/gh.tar.gz "/tmp/gh_${GH_VERSION}_linux_amd64"

COPY --chmod=0755 --from=buildx /buildx /usr/local/lib/docker/cli-plugins/docker-buildx

RUN groupadd --system blame-runtime \
    && useradd --system --create-home --gid blame-runtime --shell /usr/sbin/nologin blame-control \
    && useradd --system --create-home --gid blame-runtime --shell /bin/bash blame-project \
    && mkdir -p /opt/blame /workspace /var/lib/blame /var/log/blame \
    && chown blame-project:blame-runtime /workspace \
    && chmod 2770 /workspace \
    && chmod 0700 /var/lib/blame /var/log/blame \
    # gh takes its token from GH_TOKEN: no stored login may ship in the image.
    && test -z "$(find /root /home -path '*/.config/gh' -print -quit)"

# The browser of the agent's DevTools (headless-preview-browser.ts in
# packages/desktop/src/server): Chrome for Testing's headless shell, with the
# libraries its binary links (its ELF NEEDED entries) and a font for page
# text. Root owns it; others only read and run it. The runner gives its path
# to the agent server (src/agent-server/agent-server-supervisor.ts).
RUN dnf install -y \
      alsa-lib at-spi2-atk at-spi2-core atk dbus-libs expat glib2 glibc-common libgcc liberation-fonts \
      libX11 libXcomposite libXdamage libXext libXfixes libXrandr libxcb libxkbcommon mesa-libgbm \
      nspr nss nss-util systemd-libs unzip \
    && dnf clean all \
    && curl --fail --silent --show-error --location \
      "https://storage.googleapis.com/chrome-for-testing-public/${CHROMIUM_VERSION}/linux64/chrome-headless-shell-linux64.zip" \
      --output /tmp/chromium.zip \
    && echo "${CHROMIUM_SHA256}  /tmp/chromium.zip" | sha256sum --check --strict \
    && unzip -q /tmp/chromium.zip -d /tmp \
    && mkdir -p /opt/blame/tools \
    && mv /tmp/chrome-headless-shell-linux64 /opt/blame/tools/chromium \
    && chown -R root:root /opt/blame/tools/chromium \
    && chmod -R a+rX,go-w /opt/blame/tools/chromium \
    && ldd /opt/blame/tools/chromium/chrome-headless-shell > /tmp/chromium-ldd.txt \
    && ! grep "not found" /tmp/chromium-ldd.txt \
    && rm -f /tmp/chromium.zip /tmp/chromium-ldd.txt

WORKDIR /opt/blame
COPY packages/sandbox-runner/package.json ./package.json
COPY packages/sandbox-runner/dist/blame-sandbox-runner.cjs ./dist/blame-sandbox-runner.cjs
RUN mkdir -p /opt/blame/bin \
    && ln -sf /opt/blame/dist/blame-sandbox-runner.cjs /opt/blame/bin/blame-sandbox-runner \
    && ln -sf /opt/blame/dist/blame-sandbox-runner.cjs /opt/blame/bin/blame-runnerctl \
    && chmod 0755 /opt/blame/dist/blame-sandbox-runner.cjs

# The agent of Cloud Sandbox stories: the Blame server, packaged with its
# Linux engine by scripts/sandbox-runner-release.mjs. It runs as blame-agent,
# never in the docker group, started by the runner with what the API gives
# it (packages/sandbox-runner/src/agent-server).
# npm-legacy vendors tar, so use the same verified tar as the runner's npm.
# pnpm-legacy vendors cross-spawn, so reuse the verified copy from the runner's pnpm.
COPY packages/sandbox-runner/dist/blame-server-linux-x64.tar.gz /tmp/blame-server.tar.gz
RUN mkdir -p /opt/blame-server \
    && tar -xzf /tmp/blame-server.tar.gz -C /opt/blame-server \
    && cd /opt/blame-server/lib \
    && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error \
    && npm_legacy_dir="$(node -p 'require("node:path").dirname(require.resolve("npm-legacy/package.json", { paths: ["/opt/blame-server/lib/workspace/agent-runtime"] }))')" \
    && test -f "$npm_legacy_dir/node_modules/tar/package.json" \
    && rm -rf "$npm_legacy_dir/node_modules/tar" \
    && cp -R /usr/local/lib/node_modules/npm/node_modules/tar "$npm_legacy_dir/node_modules/tar" \
    && test "$(node -p 'require(process.argv[1]).version' "$npm_legacy_dir/node_modules/tar/package.json")" = "$NPM_TAR_VERSION" \
    && pnpm_legacy_dir="$(node -p 'require("node:path").dirname(require.resolve("pnpm-legacy", { paths: ["/opt/blame-server/lib/workspace/agent-runtime"] }))')" \
    && pnpm_legacy_cross_spawn="$pnpm_legacy_dir/dist/node_modules/cross-spawn" \
    && test -f "$pnpm_legacy_cross_spawn/package.json" \
    && rm -rf "$pnpm_legacy_cross_spawn" \
    && cp -R "/opt/blame/package-managers/pnpm/${BLAME_PNPM_VERSION}/node_modules/pnpm/dist/node_modules/cross-spawn" "$pnpm_legacy_cross_spawn" \
    && test "$(node -p 'require(process.argv[1]).version' "$pnpm_legacy_cross_spawn/package.json")" = "$PNPM_CROSS_SPAWN_VERSION" \
    && chmod -R a+rX,go-w /opt/blame-server \
    && useradd --system --create-home --home-dir /var/lib/blame-agent --gid blame-runtime --shell /bin/bash blame-agent \
    && chmod 0700 /var/lib/blame-agent \
    && rm /tmp/blame-server.tar.gz

ENV BLAME_RUNNER_VERSION=${BLAME_RUNNER_VERSION}
ENV BLAME_RUNNER_IMAGE_DIGEST=${BLAME_RUNNER_IMAGE_DIGEST}
ENV BLAME_PACKAGE_MANAGER_ROOT=/opt/blame/package-managers
ENV PATH="/opt/blame/bin:${PATH}"
# Chrome's own sandbox needs user namespaces a sandbox may not give: the
# story's sandbox is the boundary, and the browser opens only its preview.
ENV BLAME_HEADLESS_CHROME=/opt/blame/tools/chromium/chrome-headless-shell
ENV BLAME_HEADLESS_CHROME_NO_SANDBOX=1

# The trusted supervisor owns dockerd and the control-plane state. Compose
# pins every project container to an unprivileged identity and never exposes
# the daemon socket to project services.
USER root
WORKDIR /workspace

COPY packages/sandbox-runner/ttyd-LICENSE /opt/blame/tools/NOTICE

# ttyd is a static MIT-licensed binary shared read-only with terminal services.
RUN mkdir -p /opt/blame/tools \
    && curl --fail --silent --show-error --location \
      https://github.com/tsl0922/ttyd/releases/download/1.7.7/ttyd.x86_64 \
      --output /opt/blame/tools/ttyd \
    && echo "8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55  /opt/blame/tools/ttyd" | sha256sum --check --strict \
    && chmod 755 /opt/blame/tools/ttyd
