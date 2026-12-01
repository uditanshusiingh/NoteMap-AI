#!/usr/bin/env bash
set -Eeuo pipefail

# Provisions the NoteMap long-media GCP pipeline and prints the Vercel env setup.
# Run from any directory: bash scripts/deploy-long-media-gcp.sh PROJECT_ID REGION BUCKET_NAME

PROJECT_ID="${1:-}"
REGION="${2:-asia-south1}"
BUCKET="${3:-}"
if [[ -z "$PROJECT_ID" || -z "$BUCKET" ]]; then
  echo "Usage: bash scripts/deploy-long-media-gcp.sh PROJECT_ID REGION UNIQUE_BUCKET_NAME" >&2
  exit 2
fi
if ! command -v gcloud >/dev/null || ! command -v docker >/dev/null; then
  echo "Install Google Cloud CLI and Docker, then retry." >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_REPO="notemap"
IMAGE_NAME="media-worker"
IMAGE_TAG="latest"
AR_HOST="${REGION}-docker.pkg.dev"
IMAGE="${AR_HOST}/${PROJECT_ID}/${IMAGE_REPO}/${IMAGE_NAME}:${IMAGE_TAG}"
TOPIC="notemap-media-jobs"
JOB="notemap-media-worker"
SERVICE="notemap-media-dispatcher"
API_SA="notemap-vercel-api"
DISPATCH_SA="notemap-media-dispatcher"
WORKER_SA="notemap-media-worker"
PUSH_SA="notemap-pubsub-push"
API_EMAIL="${API_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
DISPATCH_EMAIL="${DISPATCH_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
WORKER_EMAIL="${WORKER_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
PUSH_EMAIL="${PUSH_SA}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud config set project "$PROJECT_ID"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com firestore.googleapis.com pubsub.googleapis.com secretmanager.googleapis.com iam.googleapis.com --project "$PROJECT_ID"

ensure_sa() {
  local name="$1"
  gcloud iam service-accounts describe "$name@$PROJECT_ID.iam.gserviceaccount.com" >/dev/null 2>&1 ||
    gcloud iam service-accounts create "$name" --display-name="$name" --project "$PROJECT_ID"
}
ensure_sa "$API_SA"
ensure_sa "$DISPATCH_SA"
ensure_sa "$WORKER_SA"
ensure_sa "$PUSH_SA"

gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 ||
  gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT_ID" --location "$REGION" --uniform-bucket-level-access --public-access-prevention

gcloud firestore databases describe --database="(default)" --project "$PROJECT_ID" >/dev/null 2>&1 ||
  gcloud firestore databases create --database="(default)" --location "$REGION" --type=firestore-native --project "$PROJECT_ID"

gcloud pubsub topics describe "$TOPIC" --project "$PROJECT_ID" >/dev/null 2>&1 ||
  gcloud pubsub topics create "$TOPIC" --project "$PROJECT_ID"

gcloud artifacts repositories describe "$IMAGE_REPO" --location "$REGION" --project "$PROJECT_ID" >/dev/null 2>&1 ||
  gcloud artifacts repositories create "$IMAGE_REPO" --repository-format=docker --location "$REGION" --project "$PROJECT_ID"

# Least-privilege roles for the application identities.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$API_EMAIL" --role="roles/storage.objectAdmin" --quiet
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$API_EMAIL" --role="roles/datastore.user" --quiet
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$API_EMAIL" --role="roles/pubsub.publisher" --quiet

gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$WORKER_EMAIL" --role="roles/storage.objectAdmin" --quiet
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$WORKER_EMAIL" --role="roles/datastore.user" --quiet
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DISPATCH_EMAIL" --role="roles/run.developer" --quiet
gcloud iam service-accounts add-iam-policy-binding "$WORKER_EMAIL" --member="serviceAccount:$DISPATCH_EMAIL" --role="roles/iam.serviceAccountUser" --project "$PROJECT_ID" --quiet
gcloud run jobs add-iam-policy-binding "$JOB" --member="serviceAccount:$DISPATCH_EMAIL" --role="roles/run.invoker" --region "$REGION" --project "$PROJECT_ID" >/dev/null 2>&1 || true

gcloud auth configure-docker "$AR_HOST" --quiet
docker build -t "$IMAGE" "$REPO_ROOT/media-worker"
docker push "$IMAGE"

# Add provider credentials to Secret Manager only when supplied in this shell.
if [[ -n "${GROQ_API_KEY:-}" ]]; then
  gcloud secrets describe groq-transcription-api-key --project "$PROJECT_ID" >/dev/null 2>&1 ||
    gcloud secrets create groq-transcription-api-key --replication-policy=automatic --project "$PROJECT_ID"
  printf '%s' "$GROQ_API_KEY" | gcloud secrets versions add groq-transcription-api-key --data-file=- --project "$PROJECT_ID"
  gcloud secrets add-iam-policy-binding groq-transcription-api-key --member="serviceAccount:$WORKER_EMAIL" --role="roles/secretmanager.secretAccessor" --project "$PROJECT_ID" --quiet
fi
if [[ -n "${OPENAI_API_KEY:-}" ]]; then
  gcloud secrets describe openai-transcription-api-key --project "$PROJECT_ID" >/dev/null 2>&1 ||
    gcloud secrets create openai-transcription-api-key --replication-policy=automatic --project "$PROJECT_ID"
  printf '%s' "$OPENAI_API_KEY" | gcloud secrets versions add openai-transcription-api-key --data-file=- --project "$PROJECT_ID"
  gcloud secrets add-iam-policy-binding openai-transcription-api-key --member="serviceAccount:$WORKER_EMAIL" --role="roles/secretmanager.secretAccessor" --project "$PROJECT_ID" --quiet
fi

JOB_SECRETS=()
if gcloud secrets describe groq-transcription-api-key --project "$PROJECT_ID" >/dev/null 2>&1; then
  JOB_SECRETS+=("GROQ_API_KEY=groq-transcription-api-key:latest")
fi
if gcloud secrets describe openai-transcription-api-key --project "$PROJECT_ID" >/dev/null 2>&1; then
  JOB_SECRETS+=("OPENAI_API_KEY=openai-transcription-api-key:latest")
fi
if [[ ${#JOB_SECRETS[@]} -eq 0 ]]; then
  echo "No Groq/OpenAI key found in Secret Manager. Set GROQ_API_KEY or OPENAI_API_KEY and rerun to configure transcription." >&2
  exit 3
fi
SECRET_FLAGS="$(IFS=,; echo "${JOB_SECRETS[*]}")"

gcloud run jobs deploy "$JOB" --image "$IMAGE" --region "$REGION" --project "$PROJECT_ID" \
  --tasks 1 --parallelism 1 --task-timeout 24h --max-retries 1 --cpu 4 --memory 8Gi \
  --service-account "$WORKER_EMAIL" --command python --args main.py \
  --set-env-vars "GCP_PROJECT_ID=$PROJECT_ID" --set-secrets "$SECRET_FLAGS"

gcloud run deploy "$SERVICE" --image "$IMAGE" --region "$REGION" --project "$PROJECT_ID" \
  --no-allow-unauthenticated --service-account "$DISPATCH_EMAIL" \
  --set-env-vars "GCP_PROJECT_ID=$PROJECT_ID,GCP_RUN_REGION=$REGION,GCP_MEDIA_WORKER_JOB=$JOB"

SERVICE_URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT_ID" --format='value(status.url)')"
gcloud run services add-iam-policy-binding "$SERVICE" --region "$REGION" --project "$PROJECT_ID" \
  --member="serviceAccount:$PUSH_EMAIL" --role="roles/run.invoker" --quiet

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
PUBSUB_AGENT="service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com"
gcloud iam service-accounts add-iam-policy-binding "$PUSH_EMAIL" --project "$PROJECT_ID" \
  --member="serviceAccount:$PUBSUB_AGENT" --role="roles/iam.serviceAccountTokenCreator" --quiet

gcloud pubsub subscriptions describe "${TOPIC}-push" --project "$PROJECT_ID" >/dev/null 2>&1 ||
  gcloud pubsub subscriptions create "${TOPIC}-push" --project "$PROJECT_ID" \
    --topic "$TOPIC" --push-endpoint="$SERVICE_URL/tasks/process" \
    --push-auth-service-account="$PUSH_EMAIL" --push-auth-token-audience="$SERVICE_URL"

# CORS is restricted to the production web app.
CORS_FILE="$(mktemp)"
cat > "$CORS_FILE" <<'JSON'
[{"origin":["https://notemap-ai.vercel.app"],"method":["PUT","GET","HEAD"],"responseHeader":["Content-Type","ETag"],"maxAgeSeconds":3600}]
JSON
gcloud storage buckets update "gs://$BUCKET" --cors-file="$CORS_FILE"
rm -f "$CORS_FILE"

# Create a key only for the Vercel API identity. Keep it out of Git.
KEY_FILE="$REPO_ROOT/notemap-gcp-vercel-key.json"
if [[ -e "$KEY_FILE" ]]; then KEY_FILE="$REPO_ROOT/notemap-gcp-vercel-key-$(date +%s).json"; fi
gcloud iam service-accounts keys create "$KEY_FILE" --iam-account="$API_EMAIL" --project "$PROJECT_ID"
chmod 600 "$KEY_FILE"

cat <<EOF

GCP resources are deployed.
Dispatcher URL: $SERVICE_URL
Bucket: gs://$BUCKET
Topic: $TOPIC
Cloud Run Job: $JOB

NEXT: Add these Vercel Production environment variables (do not commit the key):
  GCP_PROJECT_ID=$PROJECT_ID
  GCS_MEDIA_BUCKET=$BUCKET
  GCP_MEDIA_JOBS_TOPIC=$TOPIC
  GCP_SERVICE_ACCOUNT_JSON=<paste the full contents of $KEY_FILE>

Then redeploy the Vercel Production deployment.
The key file is ignored by the repository .gitignore.
EOF
