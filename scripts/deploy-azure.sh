#!/usr/bin/env bash
# Provisions and deploys the whole Phase 2 solution from Azure Cloud Shell.
#   git clone https://github.com/Jayraj-sinh/nutritional-insights-phase2 && cd nutritional-insights-phase2
#   bash scripts/deploy-azure.sh
set -euo pipefail

RG=${RG:-diet-analysis-rg}
LOC=${LOC:-canadacentral}            # main region (allowed by the Azure for Students policy)
SWA_LOC=${SWA_LOC:-westus2}          # Static Web Apps (Free) is not offered in Canada Central
SUFFIX=${SUFFIX:-jg1201}
ST=${ST:-dietinsights${SUFFIX}}      # storage account: lowercase, globally unique
FUNC=${FUNC:-diet-insights-func-${SUFFIX}}
SWA=${SWA:-diet-insights-dashboard}
CSV_URL=${CSV_URL:-https://raw.githubusercontent.com/Jayraj-sinh/nutritional-insights/main/data/All_Diets.csv}

step() { echo; echo "==> $*"; }

step "1. Resource group $RG ($LOC)"
az group create -n "$RG" -l "$LOC" -o table

step "2. Storage account $ST + container 'datasets'"
az storage account create -n "$ST" -g "$RG" -l "$LOC" --sku Standard_LRS --min-tls-version TLS1_2 \
  --allow-blob-public-access false -o table
CONN=$(az storage account show-connection-string -n "$ST" -g "$RG" -o tsv)
az storage container create -n datasets --connection-string "$CONN" -o table

step "3. Upload All_Diets.csv"
curl -fsSL "$CSV_URL" -o /tmp/All_Diets.csv
az storage blob upload -c datasets -n All_Diets.csv -f /tmp/All_Diets.csv --overwrite --connection-string "$CONN" -o table

step "4. Function App $FUNC (Linux, Python 3.11, Consumption)"
az functionapp create -n "$FUNC" -g "$RG" --storage-account "$ST" --consumption-plan-location "$LOC" \
  --runtime python --runtime-version 3.11 --functions-version 4 --os-type Linux -o table

step "5. App settings (connection string kept out of the code)"
az functionapp config appsettings set -n "$FUNC" -g "$RG" -o none --settings \
  AZURE_STORAGE_CONNECTION_STRING="$CONN" DATASET_CONTAINER=datasets DATASET_BLOB=All_Diets.csv
az functionapp config appsettings list -n "$FUNC" -g "$RG" --query "[].name" -o tsv

step "6. Publish the function code"
sleep 30
(cd backend && func azure functionapp publish "$FUNC" --python)
FUNC_URL="https://$(az functionapp show -n "$FUNC" -g "$RG" --query defaultHostName -o tsv)/api"

step "7. Static Web App $SWA ($SWA_LOC)"
az staticwebapp create -n "$SWA" -g "$RG" -l "$SWA_LOC" --sku Free -o table
SWA_HOST=$(az staticwebapp show -n "$SWA" -g "$RG" --query defaultHostname -o tsv)

step "8. CORS: allow only the dashboard origin"
az functionapp cors add -n "$FUNC" -g "$RG" --allowed-origins "https://$SWA_HOST" -o table

step "9. Point the dashboard at the function and deploy it"
sed -i "s#API_BASE: \".*\"#API_BASE: \"$FUNC_URL\"#" frontend/config.js
cat frontend/config.js
TOKEN=$(az staticwebapp secrets list -n "$SWA" -g "$RG" --query properties.apiKey -o tsv)
npx -y @azure/static-web-apps-cli deploy ./frontend --deployment-token "$TOKEN" --env production

step "Done"
echo "Function endpoint : $FUNC_URL/insights"
echo "Dashboard         : https://$SWA_HOST"
curl -s "$FUNC_URL/insights" | head -c 300; echo
