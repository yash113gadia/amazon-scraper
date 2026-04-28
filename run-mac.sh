#!/bin/bash
cd "$(dirname "$0")"
echo "Starting Amazon Scraper..."
echo "Opening http://localhost:3000"
open http://localhost:3000
node server.js