# Nutritional Insights – Phase 2: Cloud Dashboard

Cloud Computing (SAIT) · Project Phase 2 · Jayraj Sinh Gohil

Phase 1 repo: https://github.com/Jayraj-sinh/nutritional-insights (Pandas analysis, Docker, Azurite-simulated serverless function, GitHub Actions). The cleaning rules here are the same as Phase 1, so the dashboard averages should match the Phase 1 report (7,801 records after removing 5 duplicates).

Phase 1 ran the diet analysis locally (Azure Functions Core Tools + Azurite).
Phase 2 moves it to Azure: the dataset lives in **Azure Blob Storage**, the analysis runs in an
**Azure Function App**, and a **Static Web App** dashboard calls the function and draws the charts.

```
Browser ──► Azure Static Web App (frontend/)  ──fetch──►  Azure Function App (backend/)
                                                              │  /api/insights  /api/recipes
                                                              │  /api/clusters  /api/health
                                                              ▼
                                                  Azure Blob Storage  datasets/All_Diets.csv
```

## Live links
| Item | URL |
|---|---|
| Dashboard (Static Web App) | https://agreeable-stone-01f70541e.3.azurestaticapps.net |
| Function endpoint | https://diet-insights-func-jg1201.azurewebsites.net/api/insights |

## Repository layout
```
backend/            Azure Function (Python v2 model)
  function_app.py   HTTP endpoints, blob download, execution-time metadata
  analysis.py       cleaning + aggregation logic (same rules as Phase 1)
  tests/            pytest unit tests (run in CI before deploy)
frontend/           Static dashboard (HTML/CSS/JS + Chart.js)
  config.js         <- set API_BASE to your Function App URL
.github/workflows/  CI/CD: deploy-function.yml, deploy-frontend.yml
```

## API
| Endpoint | Params | Returns |
|---|---|---|
| `GET /api/insights` | `diet`, `refresh=true` | bar, scatter, heatmap and pie data + top-protein recipes |
| `GET /api/recipes` | `diet`, `page`, `page_size` | paginated recipe list |
| `GET /api/clusters` | `diet`, `k` | k-means clusters on protein/carbs/fat |
| `GET /api/health` | – | `{"status":"ok"}` |

Every response includes `metadata.execution_time_ms`, data source, and timestamps. The dashboard shows these.

## Deploy (Azure CLI)
The quickest way is the script used for this deployment, run from Azure Cloud Shell:

```bash
git clone https://github.com/Jayraj-sinh/nutritional-insights-phase2 && cd nutritional-insights-phase2
bash scripts/deploy-azure.sh
```

The same steps by hand (pick globally unique names and keep them consistent):

```bash
RG=diet-analysis-rg
LOC=canadacentral
ST=dietanalysisst$RANDOM          # storage account: lowercase, 3-24 chars
FUNC=diet-analysis-func-$RANDOM
SWA=diet-analysis-dashboard

az login
az group create -n $RG -l $LOC

# 1. Storage account + container + dataset
az storage account create -n $ST -g $RG -l $LOC --sku Standard_LRS
CONN=$(az storage account show-connection-string -n $ST -g $RG -o tsv)
az storage container create -n datasets --connection-string "$CONN"
az storage blob upload -c datasets -n All_Diets.csv -f All_Diets.csv --connection-string "$CONN"

# 2. Function App (Linux, Python 3.11, consumption plan)
az functionapp create -n $FUNC -g $RG --storage-account $ST \
  --consumption-plan-location $LOC --runtime python --runtime-version 3.11 \
  --functions-version 4 --os-type Linux

# 3. App settings (environment variables - no secrets in code)
az functionapp config appsettings set -n $FUNC -g $RG --settings \
  AZURE_STORAGE_CONNECTION_STRING="$CONN" DATASET_CONTAINER=datasets DATASET_BLOB=All_Diets.csv

# 4. Deploy the code
cd backend && func azure functionapp publish $FUNC && cd ..

# 5. Test
curl https://$FUNC.azurewebsites.net/api/insights | head -c 400

# 6. Static Web App (the free tier is only offered in some regions, e.g. westus2 / centralus / eastus2)
az staticwebapp create -n $SWA -g $RG -l westus2 --sku Free
SWA_HOST=$(az staticwebapp show -n $SWA -g $RG --query defaultHostname -o tsv)

# 7. Allow the dashboard to call the function (CORS)
az functionapp cors add -n $FUNC -g $RG --allowed-origins https://$SWA_HOST
```

Then set `API_BASE` in `frontend/config.js` to `https://<FUNC>.azurewebsites.net/api` and deploy the frontend
(GitHub Actions below, or `swa deploy ./frontend --env production`).

## CI/CD (GitHub Actions)
Add these in **Repo → Settings → Secrets and variables → Actions**:

| Name | Type | Where to get it |
|---|---|---|
| `AZURE_FUNCTIONAPP_PUBLISH_PROFILE` | Secret | Portal → Function App → *Get publish profile* (enable **SCM Basic Auth** under Configuration first) |
| `AZURE_STATIC_WEB_APPS_API_TOKEN` | Secret | `az staticwebapp secrets list -n $SWA --query properties.apiKey -o tsv` |
| `AZURE_FUNCTIONAPP_NAME` | Variable | your Function App name |

A push to `main` runs the unit tests, then deploys the backend and/or the frontend.

## Run locally
```bash
cd backend
cp local.settings.example.json local.settings.json   # put your connection string in it
pip install -r requirements.txt
func start                                           # http://localhost:7071/api/insights
```
For the frontend, set `API_BASE` to `http://localhost:7071/api` and open `frontend/index.html` with any static server.
