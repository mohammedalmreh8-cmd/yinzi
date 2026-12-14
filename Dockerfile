FROM node:20-bookworm-slim

# System packages: Python 3 for the edge-tts worker, plus certs for TLS.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       python3 python3-pip python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# JavaScript dependencies (use the lockfile for reproducible installs).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Python TTS dependency in an isolated virtualenv.
COPY requirements.txt ./
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -U pip \
    && /opt/venv/bin/pip install --no-cache-dir -r requirements.txt
ENV PATH="/opt/venv/bin:${PATH}"

# Application code.
COPY server ./server
COPY public ./public

# Runtime cache directory for synthesized audio / translations.
RUN mkdir -p /app/cache
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# The server spawns `python3` from PATH, which resolves to the venv.
CMD ["npm", "start"]
