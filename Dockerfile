# Sandbox for factory runs. Each run gets a new container, so an agent cannot
# change the host or other runs.
#
#   docker build -t software-factory .
#   docker run --rm -e ANTHROPIC_API_KEY -v "$PWD/specs:/app/specs:ro" -v "$PWD/runs:/app/runs" \
#     software-factory node factory/run.mjs specs/jane-doe.json
FROM mcr.microsoft.com/playwright:v1.66.1-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY template/package*.json template/
RUN npm ci --prefix template
COPY . .
RUN useradd -m factory && chown -R factory /app
USER factory
CMD ["node", "factory/run.mjs", "spec/examples/jane-doe.json"]
