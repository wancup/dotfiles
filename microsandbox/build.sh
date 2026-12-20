#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker build --provenance=false \
    -f microsandbox/Dockerfile \
    --output type=oci,dest=- . \
    | msb load --tag dev-msb:local
