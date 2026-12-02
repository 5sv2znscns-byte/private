FROM node:22-alpine
WORKDIR /app
COPY . .
ENV DB_PATH=/data/citas.db
EXPOSE 3000
CMD ["node", "server.js"]
