FROM node:24-slim AS frontend
WORKDIR /app
COPY package*.json ./
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci
COPY index.html tsconfig.json ./
COPY src ./src
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py team_auth.py team_records.py .
COPY --from=frontend /app/dist ./dist
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
