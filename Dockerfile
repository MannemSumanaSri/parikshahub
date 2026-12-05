FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Keeps stack traces out of HTTP error responses.
ENV NODE_ENV=production
