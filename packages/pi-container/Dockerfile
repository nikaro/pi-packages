FROM ghcr.io/j178/prek:0.5.11 AS prek

FROM docker.io/alpine:3.24.4

RUN apk add --no-cache \
        # dev-tools
        build-base \
        git \
        openssh-client \
        # system-tools
        fd \
        file \
        findutils \
        grep \
        jq \
        opentofu \
        procps-ng \
        ripgrep \
        tmux \
        tree \
        yq \
        # network tools
        bind-tools \
        ca-certificates \
        curl \
        # shell tools
        bash \
        fish \
        shellcheck \
        shfmt \
        # node.js tools
        nodejs \
        npm \
        pnpm \
        # python tools
        python3 \
        uv \
        # go tools
        go \
        golangci-lint \
    && :

COPY --from=prek /prek /usr/local/bin/prek
