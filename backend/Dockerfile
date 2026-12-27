FROM python:3.12-slim
WORKDIR /srv
# INSTALL_ML=true adds PyTorch, SAM and geoai-py (several GB).
ARG INSTALL_ML=false
# rasterio needs libexpat, OpenCV (part of the ML packages) needs the other two.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 \
       $([ "$INSTALL_ML" = "true" ] && echo "libgl1 libglib2.0-0") \
    && rm -rf /var/lib/apt/lists/*
COPY requirements*.txt ./
RUN if [ "$INSTALL_ML" = "true" ]; then \
      pip install --no-cache-dir -r requirements-ml.txt; \
    else \
      pip install --no-cache-dir -r requirements.txt; \
    fi
COPY app ./app
RUN useradd --create-home --uid 1000 app && mkdir -p /home/app/.cache && chown -R app /home/app
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
