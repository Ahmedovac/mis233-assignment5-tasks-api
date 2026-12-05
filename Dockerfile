FROM denoland/deno:2.9.8
WORKDIR /app
COPY deno.json deno.lock* ./
COPY src ./src
COPY drizzle ./drizzle
RUN deno cache src/main.ts
RUN mkdir -p /data /app/uploads && chown -R deno:deno /data /app/uploads
USER deno
ENV DATABASE_URL=file:/data/tasks.db
ENV PORT=8000
ENV APP_ENV=production
EXPOSE 8000
CMD ["run", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "--allow-ffi", "--allow-sys", "--unstable-kv", "--unstable-cron", "src/main.ts"]
