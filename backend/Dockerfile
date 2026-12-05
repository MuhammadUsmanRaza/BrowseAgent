# The backend as one image. Render builds it (see render.yaml), and so does CI.
# Python and uv come from uv's official image, pinned to the uv version that wrote uv.lock.
FROM ghcr.io/astral-sh/uv:0.9.15-python3.12-bookworm-slim

# Compile to bytecode for a faster start; copy instead of hard-link (the cache is a separate
# mount); leave out the dev tools (pytest, ruff, the test database).
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_NO_DEV=1 PYTHONUNBUFFERED=1
WORKDIR /app

# Dependencies first: this layer is reused until uv.lock or pyproject.toml change.
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project

COPY . /app
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked

# Never run as root.
RUN useradd --create-home --uid 10001 app
USER app

# Render sets PORT (10000 there); 8000 when you run the image yourself.
ENV PATH="/app/.venv/bin:$PATH" PORT=8000
EXPOSE 8000
CMD ["sh", "start.sh"]
