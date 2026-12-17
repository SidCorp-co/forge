# The cluster agent's image: node, kubectl and a copy of the agent (no dependency to install).
# Build from packages/infra-agent: docker build -f deploy/k8s/Dockerfile -t <registry>/forge-infra-agent:<version> .
FROM node:22-bookworm-slim
ARG KUBECTL_VERSION
RUN test -n "$KUBECTL_VERSION" \
 && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
 && chmod 0755 /usr/local/bin/kubectl \
 && apt-get purge -y curl && rm -rf /var/lib/apt/lists/*
COPY bin /opt/forge-infra-agent/bin
COPY src /opt/forge-infra-agent/src
COPY package.json /opt/forge-infra-agent/package.json
USER 10001
ENTRYPOINT ["node", "/opt/forge-infra-agent/bin/forge-infra-agent.mjs"]
