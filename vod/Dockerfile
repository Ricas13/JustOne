FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8100/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
