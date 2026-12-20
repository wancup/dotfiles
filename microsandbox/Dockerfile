FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git openssh-client socat \
    && rm -rf /var/lib/apt/lists/*

ENV HOME=/root \
    AQUA_ROOT_DIR=/root/.local/share/aquaproj-aqua \
    AQUA_GLOBAL_CONFIG=/root/.config/aquaproj-aqua/aqua.yaml
ENV PATH="${AQUA_ROOT_DIR}/bin:${PATH}"
RUN curl -fsSLo /usr/local/bin/aqua-installer https://raw.githubusercontent.com/aquaproj/aqua-installer/v4.0.5/aqua-installer \
    && echo '451028d56959cc738564885b1dbebc2691ea038ffde04e2472e4d486a3591146  /usr/local/bin/aqua-installer' | sha256sum -c - \
    && chmod +x /usr/local/bin/aqua-installer \
    && /usr/local/bin/aqua-installer

COPY .config/aquaproj-aqua/ /mnt/dev-msb/dotfiles/.config/aquaproj-aqua/
RUN for name in .agents .claude .config .pi .vimrc .zshrc; do \
        ln -s "/mnt/dev-msb/dotfiles/$name" "$HOME/$name" || exit 1; \
    done \
    && aqua install --all --only-link \
    && aqua install --all fd rg

WORKDIR /opt/dev-msb/npm
COPY npm/package.json npm/pnpm-lock.yaml npm/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
ENV PATH="/opt/dev-msb/npm/node_modules/.bin:${PATH}"
CMD ["/bin/bash"]
