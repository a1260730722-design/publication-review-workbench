FROM node:22-slim

WORKDIR /app

# 安装依赖
COPY 程序/package.json 程序/package-lock.json ./程序/
RUN cd 程序 && npm ci --omit=dev

# 复制应用源码与内置学院规范模板
COPY 程序 ./程序

# 云端默认数据目录（可挂载持久化卷）
RUN mkdir -p /data && chmod 777 /data

ENV NODE_ENV=production
ENV CLOUD_MODE=1
ENV PORT=7860
ENV DATA_DIR=/data

EXPOSE 7860

CMD ["node", "程序/server.cjs"]
