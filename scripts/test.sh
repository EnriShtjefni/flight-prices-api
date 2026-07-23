#!/usr/bin/env bash
# Smoke test for the Flight Prices API. Start the server first (npm start),
# then run: bash scripts/test.sh
set -u
BASE="${BASE:-http://localhost:3000}"
hr() { printf '\n\033[1m%s\033[0m\n' "$1"; }

hr "1) Valid one-way search (DUB -> STN)"
curl -s -X POST "$BASE/flights" -H 'content-type: application/json' \
  -d '{"departure":"DUB","arrival":"STN","departure_date":"2026-08-15"}' \
  | python3 -m json.tool | head -40

hr "2) Invalid airport code"
curl -s -X POST "$BASE/flights" -H 'content-type: application/json' \
  -d '{"departure":"XX","arrival":"STN","departure_date":"2026-08-15"}'
echo

hr "3) Date in the past"
curl -s -X POST "$BASE/flights" -H 'content-type: application/json' \
  -d '{"departure":"DUB","arrival":"STN","departure_date":"2020-01-01"}'
echo

hr "4) Same origin & destination"
curl -s -X POST "$BASE/flights" -H 'content-type: application/json' \
  -d '{"departure":"DUB","arrival":"DUB","departure_date":"2026-08-15"}'
echo

hr "5) Wrong HTTP method (GET)"
curl -s "$BASE/flights"; echo
