FROM node:20-bookworm-slim

# System packages: Python 3 for the edge-tts worker, plus certs for TLS.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       python3 python3-pip python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Run as a non-root user (Hugging Face Spaces requires UID 1000).
RUN useradd -m -u 1000 user
USER user

ENV HOME=/home/user \
    PATH="/home/user/.local/bin:/home/user/venv/bin:$PATH"

WORKDIR /home/user/app

# JavaScript dependencies (use the lockfile for reproducible installs).
COPY --chown=user package.json package-lock.json ./
RUN npm ci --omit=dev

# Python TTS dependency in an isolated virtualenv (inside the user's home).
COPY --chown=user requirements.txt ./
RUN python3 -m venv /home/user/venv \
    && /home/user/venv/bin/pip install --no-cache-dir -U pip \
    && /home/user/venv/bin/pip install --no-cache-dir -r requirements.txt

# Application code.
COPY --chown=user server ./server
COPY --chown=user public ./public

# Runtime cache directory for synthesized audio / translations.
RUN mkdir -p /home/user/app/cache
ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

# The server spawns `python3` from PATH, which resolves to the venv.
CMD ["npm", "start"]
