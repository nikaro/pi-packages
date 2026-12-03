FROM ghcr.io/j178/prek:0.5.12 AS prek

FROM docker.io/alpine:3.24.4

ENV GOBIN=/usr/local/bin
ENV UV_TOOL_BIN_DIR=/usr/local/bin

# renovate: datasource=npm depName=yaml-language-server
ARG YAML_LANGUAGE_SERVER_VERSION=2.0.0
# renovate: datasource=pypi depName=ty
ARG TY_VERSION=1.0.0
# renovate: datasource=pypi depName=rumdl
ARG RUMDL_VERSION=0.3.10
# renovate: datasource=go depName=github.com/nametake/golangci-lint-langserver
ARG GOLANGCI_LINT_LANGSERVER_VERSION=v0.0.12

RUN apk add --no-cache \
        # dev-tools
        build-base \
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
        tofu-ls \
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
        typescript-go \
        # python tools
        python3 \
        ruff \
        uv \
        # go tools
        go \
        gopls \
        golangci-lint \
    && ln -sf /usr/bin/tsgo /usr/local/bin/tsc \
    && go install \
        github.com/nametake/golangci-lint-langserver@${GOLANGCI_LINT_LANGSERVER_VERSION} \
    && npm install -g --silent \
        yaml-language-server@${YAML_LANGUAGE_SERVER_VERSION} \
    && uv tool install --no-cache rumdl==${RUMDL_VERSION} \
    && uv tool install --no-cache ty==${TY_VERSION} \
    && :

COPY --from=prek /prek /usr/local/bin/prek
