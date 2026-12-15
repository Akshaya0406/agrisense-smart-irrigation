FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
RUN groupadd --system agrisense && useradd --system --gid agrisense --create-home agrisense
COPY --chown=agrisense:agrisense . .
USER agrisense
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/health', timeout=3)"]
CMD ["uvicorn", "serving.main:app", "--host", "0.0.0.0", "--port", "8000"]
