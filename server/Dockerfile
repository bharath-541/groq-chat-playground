FROM public.ecr.aws/docker/library/node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
RUN npm ci --workspace server --omit=dev

COPY server/*.mjs ./server/
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/certs/aws-rds.pem
RUN chmod 0644 /etc/ssl/certs/aws-rds.pem

ENV HOST=0.0.0.0 NODE_ENV=production
USER node
EXPOSE 3001
CMD ["node", "server/index.mjs"]
