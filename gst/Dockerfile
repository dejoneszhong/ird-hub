FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -u 10001 -m gst && mkdir /app/data && chown gst:gst /app/data
COPY core.py sources.py app.py annual_export.py history_import.py home_office.py bills.py annual_fill.py invoicing.py mainfreight.py mailbox.py passkeys.py home_office_seed.json test_app.py ./
COPY templates ./templates
COPY static ./static
USER gst
ENV DATA_DIR=/app/data PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8092
CMD ["gunicorn", "--bind", "0.0.0.0:8092", "--workers", "1", "--threads", "4", "--timeout", "600", "app:app"]
