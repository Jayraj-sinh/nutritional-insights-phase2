"""
Azure Function App (Python v2 programming model) — Nutritional Insights API.

Phase 1 read All_Diets.csv from Azurite. Phase 2 reads it from a live Azure
Blob Storage account. The connection string is NOT hard-coded: it comes from
the Function App's Application Settings (environment variables).

Endpoints (all GET, anonymous so the public dashboard can call them):
  /api/insights?diet=keto                 -> data for all 4 charts
  /api/recipes?diet=keto&page=1&page_size=10
  /api/clusters?diet=keto&k=3
  /api/health
"""
import json
import logging
import os
import time
from datetime import datetime, timezone

import azure.functions as func
from azure.storage.blob import BlobServiceClient

import analysis

app = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)

CONTAINER = os.getenv("DATASET_CONTAINER", "datasets")
BLOB_NAME = os.getenv("DATASET_BLOB", "All_Diets.csv")

# Module-level cache: a warm Function instance reuses the cleaned DataFrame
_cache = {"df": None, "loaded_at": None, "load_ms": None}


def _get_dataframe(force_refresh: bool = False):
    if _cache["df"] is not None and not force_refresh:
        return _cache["df"], False
    start = time.perf_counter()
    conn_str = os.environ["AZURE_STORAGE_CONNECTION_STRING"]
    service = BlobServiceClient.from_connection_string(conn_str)
    blob = service.get_blob_client(container=CONTAINER, blob=BLOB_NAME)
    data = blob.download_blob().readall()
    _cache["df"] = analysis.load_csv_bytes(data)
    _cache["loaded_at"] = datetime.now(timezone.utc).isoformat()
    _cache["load_ms"] = round((time.perf_counter() - start) * 1000, 2)
    logging.info("Loaded %s rows from blob %s/%s", len(_cache["df"]), CONTAINER, BLOB_NAME)
    return _cache["df"], True


def _respond(payload: dict, started: float, from_blob: bool, status: int = 200) -> func.HttpResponse:
    payload["metadata"] = {
        "execution_time_ms": round((time.perf_counter() - started) * 1000, 2),
        "data_source": f"Azure Blob Storage: {CONTAINER}/{BLOB_NAME}",
        "loaded_from_blob_this_call": from_blob,
        "dataset_loaded_at": _cache["loaded_at"],
        "blob_download_ms": _cache["load_ms"],
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "function_region": os.getenv("REGION_NAME", "unknown"),
    }
    return func.HttpResponse(json.dumps(payload, default=str), status_code=status, mimetype="application/json")


def _error(e: Exception, started: float) -> func.HttpResponse:
    logging.exception("Request failed")
    return _respond({"error": str(e)}, started, False, status=500)


@app.route(route="insights", methods=["GET"])
def insights(req: func.HttpRequest) -> func.HttpResponse:
    started = time.perf_counter()
    try:
        df, fresh = _get_dataframe(req.params.get("refresh") == "true")
        return _respond(analysis.build_insights(df, req.params.get("diet")), started, fresh)
    except Exception as e:  # noqa: BLE001
        return _error(e, started)


@app.route(route="recipes", methods=["GET"])
def recipes(req: func.HttpRequest) -> func.HttpResponse:
    started = time.perf_counter()
    try:
        df, fresh = _get_dataframe()
        page = int(req.params.get("page", 1))
        size = int(req.params.get("page_size", 10))
        return _respond(analysis.get_recipes(df, req.params.get("diet"), page, size), started, fresh)
    except Exception as e:  # noqa: BLE001
        return _error(e, started)


@app.route(route="clusters", methods=["GET"])
def clusters(req: func.HttpRequest) -> func.HttpResponse:
    started = time.perf_counter()
    try:
        df, fresh = _get_dataframe()
        k = int(req.params.get("k", 3))
        return _respond(analysis.get_clusters(df, req.params.get("diet"), k), started, fresh)
    except Exception as e:  # noqa: BLE001
        return _error(e, started)


@app.route(route="health", methods=["GET"])
def health(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse(json.dumps({"status": "ok"}), mimetype="application/json")
